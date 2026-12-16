// XZX-46 crane spotting, map side: node --test RRMap/tests/loaders.test.js
// loaders.js: crane list from world.json, foot projection on the track graph, accept / full tests, chain offsets,
// travel order from the reverser, next-car choice, direction (flip the reverser), the route extended past the spot,
// the 30 m cap, dead ends, switches as set, dispatch reservations, calibration, status lines, the auto-stop payload
// (and the bridge accepts it). Never talks to a live bridge (temp folders only).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const R = require("../public/route.js");
const LD = require("../public/loaders.js");
const makeBridge = require("../bridge.js");

function piece(id, type, a, b, conn, extra) {
    const tan = { x: b.x - a.x, y: b.y - a.y, z: 0 };
    return Object.assign({ id: id, type: type, "class": "BP_SplineTrack_914_" + type, switch: false,
        start: { x: a.x, y: a.y, z: 0 }, end: { x: b.x, y: b.y, z: 0 }, start_tangent: tan, end_tangent: tan,
        connections: Object.assign({ start1: null, end1: null, end2: null, end3: null }, conn) }, extra || {});
}
// AA (0..10000) -> switch 5E toe at 10000: end1 BB straight to 30000 (dead end), end2 CC diverging to (30000, 3000)
function yard() {
    const toe = { x: 10000, y: 0 }, br = { x: 11863, y: 185 };
    return { tracks: [
        piece("AA", "Track", { x: 0, y: 0 }, toe, { end1: "5E" }),
        piece("5E", "Switch", toe, { x: 11879, y: 0 }, { start1: "AA", end1: "BB", end2: "CC" },
            { "class": "BP_SplineTrack_914_switch_right_C", switch: true, state: 0, max_state: 1 }),
        piece("BB", "Track", { x: 11879, y: 0 }, { x: 30000, y: 0 }, { start1: "5E" }),
        piece("CC", "Track", br, { x: 30000, y: 3000 }, { start1: "5E" }),
    ] };
}
const G = R.buildGraph(yard());
function states(s) { return (id) => (id === "5E" ? s : null); }
// loco leads toward +x (front coupler free, tender behind), then 3 cars, 500 cm apart
function train(x, opts) {
    opts = opts || {};
    const cars = [
        { id: "L1", loco: true, x: x, y: 0, z: 0, reverser: opts.rev == null ? 0.8 : opts.rev, speed: opts.speed || 0, coupled_front: null, coupled_rear: "T1", mass_kg: 40000 },
        { id: "T1", is_tender: true, x: x - 500, y: 0, z: 0, coupled_front: "L1", coupled_rear: "C1" },
        { id: "C1", x: x - 1000, y: 0, z: 0, type: "flatcar_logs", loadable: ["Log"], caps: { Log: 6 }, freight_type: "None", freight_amount: 0, coupled_front: "T1", coupled_rear: "C2" },
        { id: "C2", x: x - 1500, y: 0, z: 0, type: "flatcar_logs", loadable: ["Log"], caps: { Log: 6 }, freight_type: "None", freight_amount: 0, coupled_front: "C1", coupled_rear: "C3" },
        { id: "C3", x: x - 2000, y: 0, z: 0, type: "flatcar_logs", loadable: ["Log"], caps: { Log: 6 }, freight_type: "None", freight_amount: 0, coupled_front: "C2", coupled_rear: null },
    ];
    return cars;
}
function worldWith(crane, extra) {
    return Object.assign({ industries: [{ id: "I1", type: "BP_industry_logcamp_C", name: "LogCamp", x: 0, y: 0,
        storages: [{ role: "product", id: "S1", type: "Log", holds: ["Log"], amount: 40, max: 100, unlimited: false, cranes: [crane] }],
        cranes: [crane] }] }, extra || {});
}
const CRANE = { id: "K1", "class": "BP_crane_log_C", freight_type: "Log", x: 5000, y: 450, z: 0, yaw: 90, working: false, load_cap: 6, load_cap_max: 6, ray_fwd_cm: 250 };
function loaderOf(world) { return LD.loadersFrom(world)[0]; }
function P(cars, extra) {
    const w = (extra && extra.world) || worldWith(CRANE);
    return Object.assign({ world: w, graph: G, stateOf: states(0), idFor: (id) => id, loader: loaderOf(w), loco: cars[0], consist: cars, mode: "first" }, extra || {});
}

test("loaders from world.json: label, cargo, stock, crane fields, key", () => {
    const w = worldWith(CRANE);
    w.industries[0].storages[0].cranes.push(Object.assign({}, CRANE, { id: "K2", x: 5740 }));
    const list = LD.loadersFrom(w);
    assert.strictEqual(list.length, 2, "crane listed once even though the industry repeats it");
    assert.strictEqual(list[0].label, "LogCamp logs crane A");
    assert.strictEqual(list[1].label, "LogCamp logs crane B");
    assert.strictEqual(list[0].cargo, "Log");
    assert.deepStrictEqual(list[0].stock, { amount: 40, max: 100, unlimited: false, role: "product" });
    assert.strictEqual(list[0].rayFwd, 250);
    assert.strictEqual(list[0].key, "50,5");
    assert.strictEqual(LD.stockWarning(list[0]), "");
    w.industries[0].storages[0].amount = 0;
    assert.match(LD.stockWarning(LD.loadersFrom(w)[0]), /No logs in stock at LogCamp/);
});

test("projection: crane foot on the track, none when the crane is far from track", () => {
    const f = LD.footOf(G, { x: 5000, y: 450 }, states(0));
    assert.ok(f && Math.abs(f.x - 5000) < 2 && Math.abs(f.y) < 2, JSON.stringify(f && [f.x, f.y]));
    assert.strictEqual(LD.footOf(G, { x: 5000, y: 2600 }, states(0)), null, "26 m from the track");
    const cars = train(3000);
    const far = Object.assign({}, CRANE, { y: 2600 });
    const p = LD.plan(P(cars, { world: worldWith(far) }));
    assert.strictEqual(p.error, "No track near this loader.");
    assert.ok(p.noTrack);
    assert.strictEqual(LD.status(P(cars, { world: worldWith(far) })).text, "No track near this loader.");
});

test("accept / full: loadable, locked to its cargo, caps, guesses for old builds", () => {
    assert.ok(LD.accepts({ loadable: ["Log", "SteelPipe"], freight_type: "None", freight_amount: 0 }, "Log").ok);
    assert.ok(!LD.accepts({ loadable: ["Lumber"] }, "Log").ok);
    const locked = LD.accepts({ loadable: ["Log", "SteelPipe"], freight_type: "SteelPipe", freight_amount: 3 }, "Log");
    assert.ok(!locked.ok);
    assert.strictEqual(locked.why, "loaded with Steel pipes");
    assert.ok(LD.accepts({ loadable: ["Log"], freight_type: "Log", freight_amount: 3 }, "Log").locked);
    assert.ok(!LD.accepts({ loco: true }, "Log").ok);
    assert.ok(!LD.accepts({ is_tender: true }, "Coal").ok);
    const g = LD.accepts({ type: "plantationcar_hopper_large" }, "Coal");
    assert.ok(g.ok && g.guess, "guessed from the class when RRWorld gives no loadable");
    assert.deepStrictEqual(LD.fullness({ caps: { Log: 6 }, freight_type: "Log", freight_amount: 6 }, "Log"), { full: true, amount: 6, cap: 6 });
    assert.strictEqual(LD.fullness({ caps: { Log: 6 }, freight_type: "Log", freight_amount: 2 }, "Log").full, false);
    assert.strictEqual(LD.fullness({ freight_type: "Log", freight_amount: 2, freight_max: 2 }, "Log").full, true, "freight_max when no caps");
    assert.strictEqual(LD.fullness({ freight_amount: 0 }, "Log").full, false, "unknown capacity is never full");
});

test("chain offsets and travel order from the reverser and the couplers", () => {
    const cars = train(3000);
    assert.deepStrictEqual(LD.chainOffsets(cars), [0, 500, 1000, 1500, 2000]);
    assert.strictEqual(LD.travelOrder(cars, cars[0]).cars[0].id, "L1", "forward: the loco end leads");
    const back = train(3000, { rev: -0.6 });
    assert.strictEqual(LD.travelOrder(back, back[0]).cars[0].id, "C3", "reverse: the last car leads");
    assert.match(LD.travelOrder(train(3000, { rev: 0 }), train(3000, { rev: 0 })[0]).error, /reverser/);
    // consist listed the other way round: same answer
    const rv = train(3000).reverse();
    assert.strictEqual(LD.travelOrder(rv, rv.find((c) => c.id === "L1")).cars[0].id, "L1");
});

test("first spot: nearest car that takes the cargo, route runs past the spot by its offset", () => {
    const cars = train(3500);           // C1 at 2500: 25 m short of the crane at 5000
    const p = LD.plan(P(cars));
    assert.ok(!p.error, p.error);
    assert.strictEqual(p.car.id, "C1");
    assert.strictEqual(p.k, 1); assert.strictEqual(p.n, 3);
    assert.ok(Math.abs(p.moveCm - 2500) < 5, "move " + p.moveCm);
    // the routed end (the loco, 10 m ahead of C1) is sent 25 m ahead: its route ends 10 m past the spot
    assert.ok(Math.abs(p.route.result.length - 2500) < 5);
    assert.ok(Math.abs(p.route.dest.x - 6000) < 5, "route end x " + p.route.dest.x + " = spot 5000 + C1 offset 1000");
    const b = LD.buildSpot(P(cars, { dispatch: true }));
    assert.ok(!b.error, b.error);
    assert.strictEqual(b.args.mode, "auto_stop");
    assert.strictEqual(b.args.tol_cm, 150);
    assert.ok(Math.abs(b.args.target_ms - 2.7 / 2.2369363) < 0.01, "2.7 mph");
    assert.ok(Math.abs(b.args.stop_cm - 2500) < 10, "stop_cm " + b.args.stop_cm);
    assert.ok(Array.isArray(b.args.pieces) && b.args.pieces.length >= 1, "XZX-45 pieces go along");
    assert.ok(Array.isArray(b.args.switches));
    assert.match(b.text, /Spotting car 1 of 3 at LogCamp logs crane \(82 ft\)/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-ld46-"));
    try { const c = makeBridge(dir).buildCommand({ cmd: "autopilot", args: b.args }); assert.strictEqual(c.args.tol_cm, 150); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("move next car: skips the spotted car, cars that do not take the cargo and full cars", () => {
    const cars = train(6000);           // C1 at 5000 = spotted
    let p = LD.plan(P(cars, { mode: "next" }));
    assert.strictEqual(p.car.id, "C2");
    assert.ok(Math.abs(p.moveCm - 500) < 5);
    cars[3].loadable = ["Coal"];        // C2 takes coal only
    p = LD.plan(P(cars, { mode: "next" }));
    assert.strictEqual(p.car.id, "C3");
    assert.strictEqual(p.k, 2, "car 2 of 2 that take logs");
    assert.ok(Math.abs(p.moveCm - 1000) < 5);
    cars[4].freight_type = "Log"; cars[4].freight_amount = 6;   // C3 full
    p = LD.plan(P(cars, { mode: "next" }));
    assert.ok(p.done);
    assert.match(p.text, /^Car 1 of 2 at LogCamp logs crane is the last car to load here/);   // C1 itself is not full
    // first-spot mode on an already spotted, not full car
    const c2 = train(6000);
    const a = LD.plan(P(c2));
    assert.ok(a.already);
    assert.match(a.text, /Car 1 of 3 is already at/);
});

test("direction: only the way the reverser points, else flip the reverser", () => {
    const cars = train(8000, { rev: 0.7 });       // every car already past the crane
    let p = LD.plan(P(cars));
    assert.ok(p.flip);
    assert.match(p.error, /^Wrong direction: the next car that takes logs is 66 ft behind the loader .*Flip the reverser/);
    const back = train(8000, { rev: -0.7 });      // reversing: C3 (at 6000) leads toward the crane
    p = LD.plan(P(back));
    assert.ok(!p.error, p.error);
    assert.strictEqual(p.car.id, "C3");
    assert.ok(Math.abs(p.moveCm - 1000) < 5);
    assert.ok(p.route.dest.x < 6000, "route heads -x");
    assert.strictEqual(LD.buildSpot(P(train(3500, { rev: 0 }))).error, "The reverser is in neutral. Put it in gear the way the train should move, then press again.");
});

test("30 m cap per move, then press again", () => {
    const cars = train(-1000);          // C1 at -2000: 70 m from the crane... off the track start, use 0
    const c = train(1000);              // C1 at 0 -> 50 m
    const p = LD.plan(P(c));
    assert.ok(p.capped);
    assert.strictEqual(p.moveCm, 3000);
    assert.ok(Math.abs(p.toSpotCm - 5000) < 5);
    const b = LD.buildSpot(P(c));
    assert.match(b.text, /^Moving 98 ft toward car 1 of 3/);
    assert.ok(cars.length);
});

test("track ends ahead: refused with the distance", () => {
    const crane = Object.assign({}, CRANE, { x: 29500 });
    const cars = train(28000);          // C1 at 27000 needs 25 m: the loco would end at 30500, past the 30000 end
    const p = LD.plan(P(cars, { world: worldWith(crane), stateOf: states(0) }));
    assert.match(p.error, /^The track ends 66 ft ahead of the train/);
});

test("switches as set: a crane on the diverging track is not on the train's track until the switch is lined", () => {
    const crane = Object.assign({}, CRANE, { x: 16000, y: 1500 });  // beside CC
    const w = worldWith(crane);
    const cars = train(9000);
    let p = LD.plan(P(cars, { world: w, stateOf: states(0) }));
    assert.match(p.error, /not on this train's track/);
    p = LD.plan(P(cars, { world: w, stateOf: states(1) }));
    assert.ok(!p.error, p.error);
    assert.strictEqual(p.car.id, "C1");
    assert.ok(p.route.result.switches.some((s) => s.id === "5E" && s.required === 1));
});

test("dispatch: never move into a section another train holds", () => {
    const cars = train(3500);
    const w = worldWith(CRANE, { dispatch: { sections: [{ id: 1, pieces: ["AA"], holder: "OTHER", waiting: [] }] } });
    const p = LD.plan(P(cars, { world: w, nameOf: (id) => "Loco " + id }));
    assert.strictEqual(p.error, "The track ahead is reserved for Loco OTHER; wait until it clears, then press again.");
    const own = worldWith(CRANE, { dispatch: { sections: [{ id: 1, pieces: ["AA"], holder: "L1", waiting: [] }] } });
    assert.ok(!LD.plan(P(cars, { world: own })).error, "our own reservation is fine");
});

test("stopped / autopilot gating", () => {
    assert.strictEqual(LD.buildSpot(P(train(3500, { speed: 0.5 }))).error, "Stop the train first.");
    assert.match(LD.buildSpot(P(train(3500), { autopilotActive: true })).error, /autopilot is driving/);
});

test("calibrate here and the bias", () => {
    const cars = train(6120);           // C1 at 5120: loaded 1.2 m past the foot
    const c = LD.calibrate(P(cars));
    assert.ok(!c.error, c.error);
    assert.strictEqual(c.car.id, "C1");
    assert.strictEqual(c.biasCm, 120);
    // with the bias, C1 at 5120 counts as spotted and C2 is 500 cm away
    const st = LD.status(P(cars, { biasCm: 120 }));
    assert.strictEqual(st.text, "Car 1 of 3 at LogCamp logs crane (0 of 6)");
    assert.strictEqual(st.spottedId, "C1");
    const p = LD.plan(P(cars, { mode: "next", biasCm: 120 }));
    assert.ok(Math.abs(p.moveCm - 500) < 5);
    // storage keyed by position
    const store = { m: {}, getItem(k) { return this.m[k] || null; }, setItem(k, v) { this.m[k] = v; } };
    const ld = loaderOf(worldWith(CRANE));
    LD.saveBias(store, ld, 120);
    assert.strictEqual(LD.biasFor(store, ld), 120);
    LD.saveBias(store, ld, null);
    assert.strictEqual(LD.biasFor(store, ld), 0);
    assert.match(LD.calibrate(P(train(1000))).error, /^Stop the car you just loaded at the loader first/);
});

test("status lines", () => {
    let cars = train(3500);
    assert.match(LD.status(P(cars)).text, /^No car at LogCamp logs crane \(nearest car that takes logs is 82 ft away\)/);
    cars = train(6000);
    cars[2].freight_type = "Log"; cars[2].freight_amount = 6;
    const s = LD.status(P(cars));
    assert.match(s.text, /^Car 1 is full \(6 of 6\) at LogCamp logs crane\. Press Move next car/);
    cars.forEach((c) => { if (!c.loco && !c.is_tender) { c.freight_type = "Log"; c.freight_amount = 6; } });
    assert.strictEqual(LD.status(P(cars)).text, "All 3 cars are full");
    const none = train(6000); none.forEach((c) => { if (c.loadable) c.loadable = ["Coal"]; });
    assert.strictEqual(LD.status(P(none)).text, "No matching car: no car in this train takes logs.");
});

// ---- loaders-ui.js against a tiny fake DOM: popup buttons, gating, Move next car, session, status ----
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
function loadUi(opts) {
    opts = opts || {};
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "loaders-ui.js"), "utf8");
    const mem = {};
    const ls = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
    const AP = require("../public/autopilot.js");
    const win = { RailLoaders: LD, RailRoute: R, RailAutopilot: AP, localStorage: ls };
    const doc = fakeDom();
    new Function("window", "document", "setInterval", "localStorage", src)(win, doc, () => 0, ls);
    const cars = opts.cars || train(3000);
    const world = Object.assign(worldWith(CRANE), { features: { autopilot: true, engines: true }, frames: cars });
    const sent = [], hints = [];
    const byId = {}; cars.forEach((c) => { byId[c.id] = c; });
    const ui = win.RailLoadersUI.create({
        getWorld: () => world, getTracks: () => yard(), frameById: (id) => byId[id], frameTitle: (f) => f.id,
        consistOf: () => ({ cars: cars, lead: cars[0] }), canCommand: () => opts.canCommand !== false,
        features: () => world.features, setHint: (h) => hints.push(h), redraw() {}, layerOn: () => true,
        trainFor: () => ({ frameId: "L1", why: "followed" }),
        autopilotRole: () => opts.role || { local: true, role: "full" },
        sendCommand: (cmd, args, o) => { sent.push({ cmd, args }); if (o && o.onAck) o.onAck({ ok: true }); },
    });
    return { ui, doc, sent, hints, world, cars, mem };
}
const btn = (panel, text) => all(panel, (n) => n.tagName === "BUTTON" && n.textContent === text)[0];

test("UI: loader popup offers Spot logs, sends an auto-stop, starts a session, Move next car", () => {
    const { ui, doc, sent, mem, cars } = loadUi();
    const panel = doc.createElement("div");
    const rows = [];
    ui.addLoaderPanel(panel, ui.loaders()[0], (p, k, v) => rows.push(k + "=" + v));
    assert.ok(rows.indexOf("Cargo=Logs") >= 0, rows.join("|"));
    assert.ok(rows.some((r) => /^Stock=40 \/ 100/.test(r)), rows.join("|"));
    assert.ok(rows.some((r) => /^Track=beside the crane/.test(r)));
    const spot = btn(panel, "Spot logs");
    assert.ok(spot && !spot.disabled);
    spot.listeners.click();
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].cmd, "autopilot");
    assert.strictEqual(sent[0].args.action, "engage");
    assert.strictEqual(sent[0].args.mode, "auto_stop");
    assert.strictEqual(sent[0].args.tol_cm, 150);
    assert.ok(JSON.parse(mem["raillink-spot-session"])["50,5"].loaderKey === "50,5");
    // the train's panel now carries the spotting box; status reads the live snapshot
    const tp = doc.createElement("div");
    ui.addTrainPanel(tp, cars[2]);
    const mv = btn(tp, "Move next car");
    assert.ok(mv, "Move next car shown on the train while spotting");
    const line = all(tp, (n) => /spot-status/.test(n.className))[0];
    assert.match(line.textContent, /No car at LogCamp logs crane|Car 1 of 3/);
    // moving train: disabled
    cars[0].speed = 2;
    ui.refresh();
    assert.strictEqual(mv.disabled, true);
    assert.strictEqual(mv.title, "Stop the train first.");
    cars[0].speed = 0;
    ui.refresh();
    assert.strictEqual(mv.disabled, false);
});

test("UI: view-only and stopped-world gating, no track near the loader", () => {
    let u = loadUi({ role: { local: false, role: "view" } });
    let panel = u.doc.createElement("div");
    u.ui.addLoaderPanel(panel, u.ui.loaders()[0], () => {});
    assert.strictEqual(btn(panel, "Spot logs").disabled, true);
    u = loadUi({ canCommand: false });
    panel = u.doc.createElement("div");
    u.ui.addLoaderPanel(panel, u.ui.loaders()[0], () => {});
    assert.strictEqual(btn(panel, "Spot logs").disabled, true);
    u = loadUi();
    panel = u.doc.createElement("div");
    const far = LD.loadersFrom(worldWith(Object.assign({}, CRANE, { y: 2600 })))[0];
    u.ui.addLoaderPanel(panel, far, () => {});
    assert.ok(all(panel, (n) => n.textContent === "No track near this loader.").length === 1);
    assert.strictEqual(btn(panel, "Spot logs"), undefined);
});

// ---- XZX-49: chutes (coal mine) ----
const CHUTE = { id: "H1", kind: "chute", "class": "BP_chute_coalmine_C", freight_type: "Coal", x: 5000, y: 900, z: 500, yaw: 90,
    spout_x: 5000, spout_y: 120, spout_z: 420, loading: false, aim_yaw: false, aim_pitch: false, storage_id: "S9" };
function coalWorld(chute, extra) {
    const st = { role: "product", id: "S9", type: "Coal", holds: ["Coal"], amount: 109, max: 750, unlimited: false, cranes: [], chutes: [chute] };
    return Object.assign({ industries: [{ id: "I9", type: "BP_industry_coalmine_C", name: "Coalmine", x: 0, y: 0,
        storages: [{ role: "educt", id: "S8", type: "Beam", holds: ["Beam"], amount: 1, max: 30, cranes: [] }, st],
        cranes: [], chutes: [chute] }] }, extra || {});
}
function hoppers(x) {
    const cars = train(x);
    cars.slice(2).forEach((c) => { c.type = "hopperBB"; c.loadable = ["IronOre", "Coal"]; c.caps = { IronOre: 8, Coal: 10 }; });
    return cars;
}

test("chutes: listed from storages and the industry once, spout position, labels, stock", () => {
    const list = LD.loadersFrom(coalWorld(CHUTE));
    assert.strictEqual(list.length, 1);
    const l = list[0];
    assert.strictEqual(l.kind, "chute");
    assert.strictEqual(l.cargo, "Coal");
    assert.strictEqual(l.label, "Coalmine coal chute");
    assert.strictEqual(l.spotFrom, "spout");
    assert.deepStrictEqual([l.x, l.y], [5000, 120], "spot = the spout, not the chute base");
    assert.strictEqual(l.key, "50,9", "calibration key from the chute base (stable)");
    assert.strictEqual(l.stock.amount, 109);
    // an industry-level chute finds its storage by storage_id
    const w2 = coalWorld(CHUTE); w2.industries[0].storages[1].chutes = [];
    assert.strictEqual(LD.loadersFrom(w2)[0].stock.amount, 109);
});

test("chutes: a swinging chute uses its base; educt chutes and loco supply points are left out", () => {
    const swing = Object.assign({}, CHUTE, { aim_yaw: true });
    const l = LD.loadersFrom(coalWorld(swing))[0];
    assert.strictEqual(l.spotFrom, "base");
    assert.deepStrictEqual([l.x, l.y], [5000, 900]);
    const educt = coalWorld(Object.assign({}, CHUTE, { storage_id: "S8" }));
    educt.industries[0].storages[1].chutes = [];
    assert.strictEqual(LD.loadersFrom(educt).length, 0, "chute on the educt storage (unloading) is not a loader");
    const tower = coalWorld(CHUTE); tower.industries[0].type = "BP_industry_coaltower_C";
    assert.strictEqual(LD.loadersFrom(tower).length, 0, "coal tower fills tenders");
    const both = coalWorld(CHUTE);
    both.industries[0].storages[1].cranes = [Object.assign({}, CRANE, { freight_type: "Coal", x: 7000 })];
    const kinds = LD.loadersFrom(both).map((x) => x.kind + ":" + x.label).sort();
    assert.deepStrictEqual(kinds, ["chute:Coalmine coal chute", "crane:Coalmine coal crane"]);
});

test("chutes: hopper cars take coal and are spotted under the spout", () => {
    const cars = hoppers(3000);
    const w = coalWorld(CHUTE);
    const l = LD.loadersFrom(w)[0];
    assert.ok(LD.accepts(cars[2], "Coal").ok, "hopperBB takes Coal (loadable)");
    assert.strictEqual(LD.capOf(cars[2], "Coal"), 10);
    const f = LD.footOf(G, l, states(0));
    assert.ok(f && Math.abs(f.x - 5000) < 2, "spout projected onto the track");
    const b = LD.buildSpot(P(cars, { world: w, loader: l, cargo: "Coal" }));
    assert.ok(!b.error, b.error);
    assert.match(b.text, /^Spotting car 1 of 3 at Coalmine coal chute/);
    assert.strictEqual(b.args.tol_cm, 150);
    // a hopper loaded with iron ore is skipped for coal
    cars[2].freight_type = "IronOre"; cars[2].freight_amount = 4;
    const b2 = LD.buildSpot(P(cars, { world: w, loader: l, cargo: "Coal" }));
    assert.match(b2.text, /car 1 of 2/);
});

test("UI: chute popup rows and square marker", () => {
    const cars = hoppers(3000);
    const u = loadUi({ cars: cars });
    Object.assign(u.world, coalWorld(CHUTE));
    const panel = u.doc.createElement("div");
    const rows = [];
    const l = u.ui.loaders()[0];
    u.ui.addLoaderPanel(panel, l, (p, k, v) => rows.push(k + "=" + v));
    assert.ok(rows.indexOf("Chute=idle") >= 0, rows.join("|"));
    assert.ok(rows.indexOf("Spot point=under the spout") >= 0, rows.join("|"));
    assert.ok(rows.some((r) => /^Track=beside the chute/.test(r)), rows.join("|"));
    assert.ok(btn(panel, "Spot coal") && !btn(panel, "Spot coal").disabled);
    assert.ok(all(panel, (n) => n.textContent === "Chute spotting").length === 1);
});

// ---- XZX-59: several loaders at once, Move next car results shown, full cars ----
const CRANE_B = Object.assign({}, CRANE, { id: "K2", x: 5738 });
function twoCraneWorld() {
    return { industries: [{ id: "I1", type: "BP_industry_logcamp_C", name: "LogCamp", x: 0, y: 0,
        storages: [{ role: "product", id: "S1", type: "Log", holds: ["Log"], amount: 40, max: 100, unlimited: false, cranes: [CRANE, CRANE_B] }],
        cranes: [CRANE, CRANE_B] }], features: { autopilot: true, engines: true } };
}
function loadUi2(opts) {
    opts = opts || {};
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "loaders-ui.js"), "utf8");
    const mem = opts.mem || {};
    const ls = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
    const AP = require("../public/autopilot.js");
    const win = { RailLoaders: LD, RailRoute: R, RailAutopilot: AP, localStorage: ls };
    const doc = fakeDom();
    new Function("window", "document", "setInterval", "localStorage", src)(win, doc, () => 0, ls);
    const cars = opts.cars || train(6000);
    const world = Object.assign(twoCraneWorld(), { frames: cars });
    const sent = [], hints = [], acks = [];
    const ui = win.RailLoadersUI.create({
        getWorld: () => world, getTracks: () => yard(),
        frameById: (id) => cars.find((c) => String(c.id).toUpperCase() === String(id).toUpperCase()) || null, frameTitle: (f) => f.id,
        consistOf: () => ({ cars: cars, lead: cars[0] }), canCommand: () => true,
        features: () => world.features, setHint: (h) => hints.push(h), redraw() {}, layerOn: () => true,
        trainFor: () => ({ frameId: "L1", why: "followed" }), autopilotRole: () => ({ local: true, role: "full" }),
        sendCommand: (cmd, args, o) => {
            sent.push({ cmd, args });
            if (opts.deferAck) { acks.push(o && o.onAck); return; }
            const a = opts.ack || { ok: true };
            if (o && o.onAck) o.onAck(a);
        },
    });
    return { ui, doc, sent, hints, world, cars, mem, acks };
}
const loaderNamed = (ui, re) => ui.loaders().filter((l) => re.test(l.label))[0];
function popup(u, l) {
    const panel = u.doc.createElement("div");
    u.ui.addLoaderPanel(panel, l, () => {});
    return panel;
}
const resultOf = (panel) => { const n = all(panel, (x) => /spot-result/.test(x.className))[0]; return n ? n.textContent : null; };
const statusOf = (panel) => { const n = all(panel, (x) => /spot-status/.test(x.className))[0]; return n ? n.textContent : null; };

test("XZX-59 two cranes: each keeps its own session; the train panel shows a box per crane", () => {
    const u = loadUi2();
    const A = loaderNamed(u.ui, /crane A$/), B = loaderNamed(u.ui, /crane B$/);
    assert.ok(A && B && A.key !== B.key);
    popup(u, A);   // boxes exist; start sessions through Spot
    let pa = popup(u, A);
    btn(pa, "Spot logs").listeners.click();
    let pb = popup(u, B);
    btn(pb, "Spot logs").listeners.click();
    const ss = u.ui.sessions();
    assert.deepStrictEqual(Object.keys(ss).sort(), [A.key, B.key].sort(), "both sessions kept");
    const tp = u.doc.createElement("div");
    u.ui.addTrainPanel(tp, u.cars[2]);
    assert.strictEqual(all(tp, (n) => n.tagName === "BUTTON" && n.textContent === "Move next car").length, 2, "one box per crane");
    // stopping one leaves the other
    const boxes = all(tp, (n) => /autopilot spotting/.test(n.className));
    btn(boxes[0], "Stop spotting").listeners.click();
    assert.strictEqual(Object.keys(u.ui.sessions()).length, 1);
    // old single-session format is migrated
    const u2 = loadUi2({ mem: { "raillink-spot-session": JSON.stringify({ loaderKey: A.key, trainId: "L1", cargo: "Log" }) } });
    assert.ok(u2.ui.sessions()[A.key]);
});

test("XZX-59 two cranes: a car filled by crane B counts as full for crane A, no cross-talk, no double count", () => {
    const w = twoCraneWorld();
    const [A, B] = LD.loadersFrom(w);
    const cars = train(6000);                  // C1 at crane A (5000)
    const PA = (c, mode, extra) => Object.assign({ world: w, graph: G, stateOf: states(0), idFor: (id) => id, loader: A, loco: c[0], consist: c, mode }, extra || {});
    const PB = (c, mode, extra) => Object.assign(PA(c, mode, extra), { loader: B });
    // crane B filled C2 (the next car for crane A) and C3
    cars[3].freight_type = "Log"; cars[3].freight_amount = 6;
    cars[4].freight_type = "Log"; cars[4].freight_amount = 5.95;   // near capacity
    let p = LD.plan(PA(cars, "next"));
    assert.ok(p.done && p.lastOpen, JSON.stringify(p.text));
    assert.match(p.text, /^Car 1 of 3 at LogCamp logs crane A is the last car to load here/);
    assert.strictEqual(LD.status(PA(cars)).text, "Car 1 of 3 at LogCamp logs crane A (0 of 6)");
    // crane B's own view is independent and reads the same live loads
    assert.match(LD.status(PB(cars)).text, /nearest car that takes logs/);
    const allc = train(6000);
    allc.slice(2).forEach((c) => { c.freight_type = "Log"; c.freight_amount = 6; });
    assert.strictEqual(LD.status(PA(allc)).text, "All 3 cars are full");
    assert.strictEqual(LD.status(PB(allc)).text, "All 3 cars are full");
    // only C2 full: A moves to C3? no, C3 is the next after C2 -> skip full C2 and pick nothing? C3 empty here
    cars[4].freight_amount = 0; cars[4].freight_type = "None";
    p = LD.plan(PA(cars, "next"));
    assert.strictEqual(p.car.id, "C3", "skips C2 filled by crane B");
    // stale lower reading on C2 does not bring it back: session saw 6
    cars[3].freight_amount = 0; cars[3].freight_type = "None";
    p = LD.plan(PA(cars, "next"));
    assert.strictEqual(p.car.id, "C2", "live data says empty");
    p = LD.plan(PA(cars, "next", { seen: { C2: 6 } }));
    assert.strictEqual(p.car.id, "C3", "seen full stays full");
});

test("XZX-59 swap-in: the car under the crane is the one there now; a non-matching car there is ignored", () => {
    const cars = train(6000);
    // simulate a different car ending up under the crane: C2 takes the spot (train moved back 500)
    const moved = train(6500);   // C1 at 5500, C2 at 5000
    let s = LD.status(P(moved));
    assert.strictEqual(s.spottedId, "C2");
    moved[3].freight_type = "Log"; moved[3].freight_amount = 3;
    s = LD.status(P(moved));
    assert.match(s.text, /^Car 2 of 3 at LogCamp logs crane \(3 of 6\)/);
    // non-matching car under the crane
    const nm = train(6500); nm[3].loadable = ["Coal"];
    s = LD.status(P(nm));
    assert.strictEqual(s.spottedId, undefined);
    const p = LD.plan(P(nm, { mode: "next" }));
    assert.ok(p.error || p.car.id !== "C2");
    assert.ok(LD.plan(P(cars, { mode: "next" })).car.id === "C2");
});

test("XZX-59 Move next car sends a real auto-stop for the right train, distance and direction", () => {
    const u = loadUi2();
    const A = loaderNamed(u.ui, /crane A$/);
    const pa = popup(u, A);
    const mv = btn(pa, "Move next car");
    assert.ok(mv && !mv.disabled);
    mv.listeners.click();
    assert.strictEqual(u.sent.length, 1);
    const a = u.sent[0].args;
    assert.strictEqual(u.sent[0].cmd, "autopilot");
    assert.strictEqual(a.action, "engage");
    assert.strictEqual(a.mode, "auto_stop");
    assert.strictEqual(a.id, "L1");
    assert.ok(Math.abs(a.stop_cm - 500) < 10, "stop_cm " + a.stop_cm);
    const last = a.points[a.points.length - 1];
    assert.ok(last[0] > 6000, "route heads +x, the reverser direction");
    assert.match(resultOf(pa), /Spotting car 2 of 3 .*ok/);
});

test("XZX-59 Move next car refusals are shown in the box: wrong direction, reverser neutral, no matching car, too far", () => {
    // wrong direction: every car already past the crane, reverser forward
    let u = loadUi2({ cars: train(8000) });
    let pa = popup(u, loaderNamed(u.ui, /crane A$/));
    let mv = btn(pa, "Move next car");
    assert.strictEqual(mv.disabled, false, "stays live so the press can explain");
    mv.listeners.click();
    assert.strictEqual(u.sent.length, 0);
    assert.match(resultOf(pa), /^Move next car: Wrong direction: .* ft behind the loader .* Flip the reverser/);
    // reverser neutral
    u = loadUi2({ cars: train(6000, { rev: 0 }) });
    pa = popup(u, loaderNamed(u.ui, /crane A$/));
    btn(pa, "Move next car").listeners.click();
    assert.strictEqual(u.sent.length, 0);
    assert.match(resultOf(pa), /reverser is in neutral/);
    // no matching car
    const none = train(6000); none.forEach((c) => { if (c.loadable) c.loadable = ["Coal"]; });
    u = loadUi2({ cars: none });
    pa = popup(u, loaderNamed(u.ui, /crane A$/));
    btn(pa, "Move next car").listeners.click();
    assert.strictEqual(u.sent.length, 0);
    assert.match(resultOf(pa), /No matching car/);
    // too far: loader not on this train's track is reported with feet
    u = loadUi2({ cars: train(6000) });
    u.world.industries[0].storages[0].cranes = [Object.assign({}, CRANE, { x: 5000 })];
    const far = LD.plan(P(train(6000), { mode: "next" }));
    assert.ok(!far.error);
    // game refusal is shown too
    u = loadUi2({ ack: { ok: false, msg: "already at the destination" } });
    pa = popup(u, loaderNamed(u.ui, /crane A$/));
    btn(pa, "Move next car").listeners.click();
    assert.strictEqual(u.sent.length, 1);
    assert.match(resultOf(pa), /refused by the game .* already at the destination/);
});

test("XZX-59 full cars: spot target already full is skipped; fills mid-session go to the next non-full car; all full ends", () => {
    let cars = train(4000);                     // C1 at 3000, crane at 5000
    cars[2].freight_type = "Log"; cars[2].freight_amount = 6;   // C1 already full
    let p = LD.plan(P(cars));
    assert.strictEqual(p.car.id, "C2", "full first car skipped");
    cars = train(6000);                          // C1 at crane
    cars[2].freight_type = "Log"; cars[2].freight_amount = 5.9;  // filled (near cap) mid-session
    let s = LD.status(P(cars));
    assert.match(s.text, /^Car 1 is full/);
    assert.strictEqual(s.full, true);
    cars[3].freight_type = "Log"; cars[3].freight_amount = 6;    // C2 full too
    p = LD.plan(P(cars, { mode: "next" }));
    assert.strictEqual(p.car.id, "C3");
    cars[4].freight_type = "Log"; cars[4].freight_amount = 6;
    p = LD.plan(P(cars, { mode: "next" }));
    assert.ok(p.done && p.allFull);
    assert.strictEqual(p.text, "All 3 cars are full.");
    assert.strictEqual(LD.status(P(cars)).cls, "done");
    // UI: all full shows in the box and nothing is sent
    const u = loadUi2({ cars });
    const pa = popup(u, loaderNamed(u.ui, /crane A$/));
    assert.match(statusOf(pa), /^All 3 cars are full/);
    btn(pa, "Move next car").listeners.click();
    assert.strictEqual(u.sent.length, 0);
    assert.match(resultOf(pa), /All 3 cars are full/);
});

test("XZX-59 stale load data does not loop: a car seen full is not chosen again", () => {
    const cars = train(6000);
    const seen = {};
    cars[2].freight_type = "Log"; cars[2].freight_amount = 6;
    // session observes C1 full, then a stale snapshot shows it empty again
    seen.C1 = 6;
    cars[2].freight_amount = 0; cars[2].freight_type = "None";
    const p = LD.plan(P(cars, { mode: "first", seen }));
    assert.notStrictEqual(p.car && p.car.id, "C1");
    assert.strictEqual(p.car.id, "C2");
    // repeated presses keep moving forward, never back to C1
    const p2 = LD.plan(P(cars, { mode: "next", seen }));
    assert.strictEqual(p2.car.id, "C2");
});

// ---- XZX-59b: chute spotting, Move next car after the train moved ----
// The map replaces world.frames with new objects on every snapshot. A spotting box keeps the train it was
// drawn with, so a press must re-read the live frames, not plan from where the train stood when the box opened.
test("XZX-59b chute: Move next car plans from the live train position after the train moved", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "loaders-ui.js"), "utf8");
    const mem = {};
    const ls = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
    const win = { RailLoaders: LD, RailRoute: R, RailAutopilot: require("../public/autopilot.js"), localStorage: ls };
    const doc = fakeDom();
    new Function("window", "document", "setInterval", "localStorage", src)(win, doc, () => 0, ls);
    let cars = hoppers(4000);          // C1 at 3000, chute spout at 5000
    const world = Object.assign(coalWorld(CHUTE), { features: { autopilot: true, engines: true }, frames: cars });
    const sent = [];
    const ui = win.RailLoadersUI.create({
        getWorld: () => world, getTracks: () => yard(),
        frameById: (id) => world.frames.find((c) => c.id === id) || null, frameTitle: (f) => f.id,
        consistOf: (f) => ({ cars: world.frames, lead: world.frames[0] }), canCommand: () => true,
        features: () => world.features, setHint() {}, redraw() {}, layerOn: () => true,
        trainFor: () => ({ frameId: "L1", why: "followed" }), autopilotRole: () => ({ local: true, role: "full" }),
        sendCommand: (cmd, args, o) => { sent.push({ cmd, args }); if (o && o.onAck) o.onAck({ ok: true }); },
    });
    const chute = ui.loaders().filter((l) => l.kind === "chute")[0];
    const panel = doc.createElement("div");
    ui.addLoaderPanel(panel, chute, () => {});
    btn(panel, "Spot coal").listeners.click();
    assert.strictEqual(sent.length, 1, "spot sends a move");
    const box = panel;   // the spotting box is drawn in the same popup and stays open while the train moves
    // new snapshot: every frame is a new object; the train has moved so C1 is at the spout (loco 6000), C1 full
    cars = hoppers(6000);
    cars[2].freight_type = "Coal"; cars[2].freight_amount = 10;
    world.frames = cars;
    ui.refresh();
    const mv = btn(box, "Move next car");
    assert.ok(mv && !mv.disabled);
    mv.listeners.click();
    assert.strictEqual(sent.length, 2, "Move next car sends a move");
    const a = sent[1].args;
    assert.strictEqual(a.id, "L1");
    assert.ok(Math.abs(a.stop_cm - 500) < 10, "next car is one hopper (500 cm) on, stop_cm " + a.stop_cm);
    assert.notStrictEqual(JSON.stringify(a.points), JSON.stringify(sent[0].args.points), "not the same route as the first spot");
    const line = all(box, (n) => /spot-status/.test(n.className))[0];
    assert.match(line.textContent, /^Car 1 is full/);
    assert.match(resultOf(box), /Spotting car 2 of 3/);
});
