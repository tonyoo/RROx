// XZX-39 multi-train routes and multi-train autopilot, map side: node --test RRMap/tests/multi_route.test.js
// route.js overlap / conflict detection, route-ui.js with several routes (add, focus, replace the same train,
// clear one, clear all, colours, overlap banner, Line N switches confirm, drawing), and autopilot.js / autopilot-ui.js
// with several trains on autopilot (per-train status, routeIsAutoStopTrain, Disengage all, view-only gating).
// Runs on a tiny fake DOM; never talks to a live bridge.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const R = require("../public/route.js");
const AP = require("../public/autopilot.js");

// ---- a yard like route.test.js: A ->(toe) S -> end1 B (through, state 0) / end2 C (diverging, state 1)
function piece(id, type, a, b, conn, extra) {
    const tan = { x: b.x - a.x, y: b.y - a.y, z: 0 };
    return Object.assign({ id: id, type: type, "class": "BP_SplineTrack_914_" + type, switch: false,
        start: { x: a.x, y: a.y, z: 0 }, end: { x: b.x, y: b.y, z: 0 }, start_tangent: tan, end_tangent: tan,
        connections: Object.assign({ start1: null, end1: null, end2: null, end3: null }, conn) }, extra || {});
}
function yard() {
    const toe = { x: 10000, y: 0 };
    const br = { x: 10000 + 1863, y: 185 };
    return { tracks: [
        piece("A", "Track", { x: 0, y: 0 }, toe, { end1: "S" }),
        piece("S", "Switch", toe, { x: 11879, y: 0 }, { start1: "A", end1: "B", end2: "C" },
            { "class": "BP_SplineTrack_914_switch_right_C", switch: true, state: 0, max_state: 1 }),
        piece("B", "Track", { x: 11879, y: 0 }, { x: 30000, y: 0 }, { start1: "S" }),
        piece("C", "Track", br, { x: 30000, y: 3000 }, { start1: "S" }),
    ] };
}

test("route.js: shared track pieces and conflicting switches between two paths", () => {
    const g = R.buildGraph(yard());
    const toB = R.routeFrom(g, { x: 2000, y: 0, hx: 1, hy: 0 }, { x: 25000, y: 0 }, { allowReverse: false });
    const toC = R.routeFrom(g, { x: 5000, y: 0, hx: 1, hy: 0 }, { x: 25000, y: 2700 }, { allowReverse: false });
    const toB2 = R.routeFrom(g, { x: 4000, y: 0, hx: 1, hy: 0 }, { x: 20000, y: 0 }, { allowReverse: false });
    assert.ok(!toB.error && !toC.error && !toB2.error);
    assert.deepStrictEqual(R.trackIds(toB), ["A", "S", "B"]);
    assert.deepStrictEqual(R.sharedTracks(toB, toC), ["A", "S"]);
    const cf = R.conflictingSwitches(toB, toC);
    assert.strictEqual(cf.length, 1);
    assert.deepStrictEqual([cf[0].id, cf[0].a, cf[0].b], ["S", 0, 1]);
    assert.deepStrictEqual(R.conflictingSwitches(toB, toB2), [], "same leg: shared, not a conflict");
    assert.deepStrictEqual(R.routeOverlap(toB, toB2).shared, ["A", "S", "B"]);
    // disjoint
    const onC = R.routeFrom(g, { x: 20000, y: 1700, hx: 1, hy: 0.12 }, { x: 28000, y: 2800 }, { allowReverse: false });
    assert.ok(!onC.error, onC.error);
    assert.deepStrictEqual(R.routeOverlap(toB, onC), { shared: [], conflicts: [] });
    assert.deepStrictEqual(R.sharedTracks(null, toB), []);
    assert.deepStrictEqual(R.conflictingSwitches(toB, { error: "x" }), []);
});

// ---- fake DOM rich enough for route-ui.js and autopilot-ui.js
function fakeDom() {
    function node(tag) {
        const n = { tagName: String(tag).toUpperCase(), children: [], className: "", attrs: {}, listeners: {}, disabled: false,
            hidden: false, style: {}, _text: "",
            get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); },
            set textContent(v) { this._text = String(v); this.children = []; },
            appendChild(c) { this.children.push(c); c.parent = this; return c; },
            insertBefore(c, ref) { const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parent = this; return c; },
            setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; },
            addEventListener(k, fn) { this.listeners[k] = fn; },
            contains(x) { let p = x; while (p) { if (p === this) return true; p = p.parent; } return false; },
            querySelector() { return null; },
            get firstChild() { return this.children[0] || null; },
            classList: { toggle() {}, add() {}, remove() {} } };
        return n;
    }
    const body = node("body");
    const listeners = {};
    return { createElement: node, createElementNS: (ns, t) => node(t), body: body, getElementById: () => null,
        activeElement: null, addEventListener(k, fn) { listeners[k] = fn; }, listeners };
}
function all(n, pred, out) {
    out = out || [];
    if (pred(n)) out.push(n);
    (n.children || []).forEach((c) => all(c, pred, out));
    return out;
}
function buttons(n) { return all(n, (x) => x.tagName === "BUTTON"); }
function btn(n, re) { return buttons(n).filter((b) => re.test(b.textContent))[0]; }

// Trains on the yard's line A (heading +x): A = LA + car A1, B = LB + car B1, C = LC (no route), all separate.
function trains() {
    const frames = [
        { id: "LA", loco: true, x: 2000, y: 0, coupled_rear: "A1" }, { id: "A1", x: 1000, y: 0, coupled_front: "LA" },
        { id: "LB", loco: true, x: 5000, y: 0, coupled_rear: "B1" }, { id: "B1", x: 4000, y: 0, coupled_front: "LB" },
        { id: "LC", loco: true, x: 8000, y: 0, coupled_rear: "C1" }, { id: "C1", x: 7000, y: 0, coupled_front: "LC" },
    ];
    const byId = {};
    frames.forEach((f) => { byId[f.id] = f; });
    const frameById = (id) => byId[id] || null;
    const consistOf = (f) => {
        const seen = { [f.id]: true }, cars = [f];
        for (const key of ["coupled_front", "coupled_rear"]) {
            let cur = f;
            while (cur[key] && byId[cur[key]] && !seen[cur[key]]) { cur = byId[cur[key]]; seen[cur.id] = true; cars.push(cur); }
        }
        cars.sort((a, b) => b.x - a.x);   // front (largest x) first, like map.js consistOf
        return { cars, lead: cars[0] };
    };
    return { frames, byId, frameById, consistOf };
}
function fakeCtx() {
    const strokes = [], fills = [];
    const ctx = { lineWidth: 1, strokeStyle: "", fillStyle: "", globalAlpha: 1, font: "", textAlign: "", textBaseline: "", lineCap: "", lineJoin: "",
        save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {},
        stroke() { strokes.push(this.strokeStyle); }, fill() { fills.push(this.fillStyle); }, fillText() {} };
    return { ctx, strokes, fills };
}
async function loadRouteUi(opts) {
    opts = opts || {};
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "route-ui.js"), "utf8");
    const doc = fakeDom();
    const confirms = [];
    const win = { RailRoute: R, confirm: (m) => { confirms.push(m); return opts.confirm !== false; } };
    const me = opts.me || { local: true };
    const fetchStub = () => Promise.resolve({ ok: true, json: () => Promise.resolve(me) });
    const fn = new Function("window", "document", "fetch", "setInterval", src);
    fn(win, doc, fetchStub, () => 0);
    const t = trains();
    const tracks = yard();
    const world = { t: 100, host: true, features: { autopilot: true, engines: true, switches: true }, frames: t.frames,
        switches: [{ id: "S", spline_id: "S", state: 0 }] };
    const sent = [], cleared = [], clearedAll = [], hints = [];
    const c = fakeCtx();
    const ui = win.RailRouteUI.create({
        ctx: c.ctx, worldToScreen: (x, y) => ({ sx: x / 100, sy: -y / 100 }), screenToWorld: (sx, sy) => ({ x: sx * 100, y: -sy * 100 }),
        getTracks: () => tracks, getWorld: () => world, getSelection: () => null,
        frameById: t.frameById, frameTitle: (f) => "Loco " + f.id, consistOf: t.consistOf, summarizeTraction: null,
        hitAt: () => null, canCommand: () => true, features: () => world.features,
        sendCommand: (cmd, args, o) => { sent.push({ cmd, args }); if (o && o.onAck) o.onAck({ ok: true }); return Promise.resolve({}); },
        setHint: (h) => hints.push(h), redraw() {},
        routeExtras: opts.routeExtras || null,
        onRouteClear: (r) => cleared.push(r.trainId),
        onRoutesClear: opts.noAll ? null : (list) => clearedAll.push(list.map((r) => r.trainId)),
        routeStatus: opts.routeStatus || null,
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const panel = doc.body.children.filter((n) => n.tagName === "ASIDE")[0];
    return { ui, doc, panel, world, sent, cleared, clearedAll, confirms, hints, c, t };
}

test("route-ui: a second train's route is added (own colour), the first stays; focus follows the newest", async () => {
    const h = await loadRouteUi();
    assert.ok(h.ui.routeTo("LA", 25000, 0, "B yard"));
    assert.ok(h.ui.routeTo("LB", 25000, 2700, "C spur"));
    const rs = h.ui.routes();
    assert.strictEqual(rs.length, 2);
    assert.deepStrictEqual(rs.map((r) => r.trainId), ["LA", "LB"]);
    assert.notStrictEqual(rs[0].color, rs[1].color, "distinct colours");
    assert.deepStrictEqual(rs.map((r) => r.color), ["#3fc1ff", "#ff9f40"]);
    assert.strictEqual(h.ui.state().route.trainId, "LB", "the new route is focused");
    // switcher bar: two pills, Clear route + Clear all
    const pills = all(h.panel, (n) => /route-pill/.test(n.className));
    assert.strictEqual(pills.length, 2);
    assert.match(pills[0].textContent, /Loco LA/);
    assert.match(pills[1].textContent, /Loco LB/);
    assert.ok(/focused/.test(pills[1].className) && !/focused/.test(pills[0].className));
    assert.ok(btn(h.panel, /^Clear all$/), "Clear all with 2+ routes");
    // clicking A's pill focuses A
    pills[0].listeners.click();
    assert.strictEqual(h.ui.state().route.trainId, "LA");
    // clicking a train (map.js openHit) focuses its route: from a car of B
    assert.strictEqual(h.ui.focusTrain("B1"), true);
    assert.strictEqual(h.ui.state().route.trainId, "LB");
    assert.strictEqual(h.ui.focusTrain("LC"), false, "a train without a route changes nothing");
    assert.strictEqual(h.ui.state().route.trainId, "LB");
});

test("route-ui: a new route for the same train (any of its cars) replaces only that train's route", async () => {
    const h = await loadRouteUi();
    h.ui.routeTo("LA", 25000, 0, "B yard");
    h.ui.routeTo("LB", 25000, 2700, "C spur");
    const colorA = h.ui.routes()[0].color;
    h.ui.routeTo("A1", 20000, 0, "B again");   // from A's car
    const rs = h.ui.routes();
    assert.strictEqual(rs.length, 2, "still two routes");
    const a = rs.filter((r) => r.trainId === "A1")[0];
    assert.ok(a && a.dest.label === "B again");
    assert.strictEqual(a.color, colorA, "keeps the train's colour");
    assert.ok(rs.some((r) => r.trainId === "LB" && r.dest.label === "C spur"), "B untouched");
    assert.deepStrictEqual(h.cleared, [], "replacing a route never offers to disengage anything");
});

test("route-ui: Clear route clears only the focused train's; Clear all asks once for the list", async () => {
    const h = await loadRouteUi();
    h.ui.routeTo("LA", 25000, 0, "B yard");
    h.ui.routeTo("LB", 25000, 2700, "C spur");
    h.ui.focus(h.ui.routes()[0]);
    btn(h.panel, /^Clear route$/).listeners.click();
    assert.deepStrictEqual(h.ui.routes().map((r) => r.trainId), ["LB"]);
    assert.deepStrictEqual(h.cleared, ["LA"], "only A's clear hook");
    assert.strictEqual(h.ui.state().route.trainId, "LB", "focus moves to the remaining route");
    assert.ok(!btn(h.panel, /^Clear all$/), "no Clear all with one route");
    h.ui.routeTo("LC", 20000, 0, "B yard");
    h.ui.routeTo("LA", 25000, 0, "B yard");
    assert.strictEqual(h.ui.routes().length, 3);
    btn(h.panel, /^Clear all$/).listeners.click();
    assert.strictEqual(h.ui.routes().length, 0);
    assert.deepStrictEqual(h.clearedAll, [["LB", "LC", "LA"]], "one call for all of them");
    assert.strictEqual(h.panel.hidden, true);
    // without an onRoutesClear hook each route goes through onRouteClear
    const h2 = await loadRouteUi({ noAll: true });
    h2.ui.routeTo("LA", 25000, 0, "B yard");
    h2.ui.routeTo("LB", 25000, 2700, "C spur");
    h2.ui.clearAll();
    assert.deepStrictEqual(h2.cleared.sort(), ["LA", "LB"]);
});

test("route-ui: Esc on a route still picking its destination drops only that one", async () => {
    const h = await loadRouteUi();
    h.ui.routeTo("LA", 25000, 0, "B yard");
    h.ui.addTrainButton(h.doc.createElement("div"), { id: "LB" });
    const box = h.doc.createElement("div");
    h.ui.addTrainButton(box, { id: "LB" });
    assert.match(buttons(box)[0].textContent, /Add route for this train/);
    buttons(box)[0].listeners.click();
    assert.strictEqual(h.ui.routes().length, 2);
    assert.ok(h.ui.picking());
    h.doc.listeners.keydown({ key: "Escape" });
    assert.deepStrictEqual(h.ui.routes().map((r) => r.trainId), ["LA"]);
    assert.deepStrictEqual(h.cleared, [], "a route without a destination never drove anything");
    const boxA = h.doc.createElement("div");
    h.ui.addTrainButton(boxA, { id: "A1" });
    assert.match(buttons(boxA)[0].textContent, /pick new destination/);
});

test("route-ui: overlap banner and conflicting switch; Line switches asks before unlining another train", async () => {
    const h = await loadRouteUi({ confirm: false });
    h.ui.routeTo("LA", 25000, 0, "B yard");        // needs S = 0 (lined now)
    h.ui.routeTo("LB", 25000, 2700, "C spur");     // needs S = 1 (misaligned)
    const ov = h.ui.overlaps();
    assert.strictEqual(ov.length, 1);
    assert.strictEqual(ov[0].rt.trainId, "LA");
    assert.deepStrictEqual(ov[0].shared, ["A", "S"]);
    assert.strictEqual(ov[0].conflicts.length, 1);
    const banner = all(h.panel, (n) => /route-overlap/.test(n.className))[0];
    assert.ok(banner, "banner shown");
    assert.ok(/conflict/.test(banner.className), "red when a switch conflicts");
    assert.strictEqual(banner.textContent, "Overlap with Loco LA: 2 shared track pieces, 1 conflicting switch");
    // Line 1 switch: confirm says which train; declined -> nothing sent
    h.ui.lineSwitches();
    assert.strictEqual(h.confirms.length, 1);
    assert.match(h.confirms[0], /also on the route of Loco LA/);
    assert.strictEqual(h.sent.length, 0, "declined: no switch command");
    // accepted -> the switch command goes out
    const h2 = await loadRouteUi({ confirm: true });
    h2.ui.routeTo("LA", 25000, 0, "B yard");
    h2.ui.routeTo("LB", 25000, 2700, "C spur");
    h2.ui.lineSwitches();
    assert.strictEqual(h2.confirms.length, 1);
    assert.deepStrictEqual(h2.sent, [{ cmd: "switch", args: { id: "S", state: 1 } }]);
    // A (already lined) has a shared-only view from its side? It also conflicts (S needs 0 vs 1): amber/red banner on A too
    h2.ui.focus(h2.ui.routes()[0]);
    assert.strictEqual(h2.ui.overlaps()[0].conflicts.length, 1);
    // no conflict: two trains on the same leg share track only (amber), lining never asks
    const h3 = await loadRouteUi();
    h3.ui.routeTo("LA", 25000, 0, "B yard");
    h3.ui.routeTo("LB", 20000, 0, "B yard");
    const b3 = all(h3.panel, (n) => /route-overlap/.test(n.className))[0];
    assert.ok(b3 && /shared/.test(b3.className) && !/conflict/.test(b3.className));
    assert.match(b3.textContent, /^Overlap with Loco LA: 3 shared track pieces$/);
    h3.world.switches[0].state = 1;
    h3.ui.routeTo("LB", 20000, 0, "B yard");
    h3.ui.lineSwitches();
    assert.strictEqual(h3.confirms.length, 0, "no prompt without a conflict");
    assert.deepStrictEqual(h3.sent.map((c) => c.args), [{ id: "S", state: 0 }]);
});

test("route-ui: draws every route in its colour, the focused one on top with its switch markers", async () => {
    const h = await loadRouteUi();
    h.ui.routeTo("LA", 25000, 0, "B yard");
    h.ui.routeTo("LB", 25000, 2700, "C spur");
    h.c.strokes.length = 0; h.c.fills.length = 0;
    h.ui.drawPath();
    const iA = h.c.strokes.indexOf("#3fc1ff"), iB = h.c.strokes.lastIndexOf("#ff9f40");
    assert.ok(iA >= 0 && iB > iA, "unfocused A first, focused B on top: " + h.c.strokes.join(","));
    h.c.fills.length = 0;
    h.ui.drawMarks();
    assert.ok(h.c.fills.includes("#3fc1ff"), "A's destination flag in A's colour");
    assert.ok(h.c.fills.includes("#ff9f40"), "B's destination flag in B's colour");
    assert.ok(h.c.fills.includes("#ff4a4a"), "B's misaligned switch marker (focused route only)");
    assert.ok(h.c.strokes.includes("#ffb020"), "conflicting switch ring");
});

test("route-ui: route pills carry the train's autopilot status from the host", async () => {
    const h = await loadRouteUi({ routeStatus: (rt) => (rt.trainId === "LA" ? "auto-stop 15 mph" : "") });
    h.ui.routeTo("LA", 25000, 0, "B yard");
    h.ui.routeTo("LB", 25000, 2700, "C spur");
    const pills = all(h.panel, (n) => /route-pill/.test(n.className));
    assert.match(pills[0].textContent, /auto-stop 15 mph/);
    assert.match(pills[1].textContent, /1 to line/);
    assert.doesNotMatch(pills[1].textContent, /auto-stop/);
});

// ---- autopilot: several trains at once
const LIST = [
    { active: true, id: "LA", mode: "auto_stop", target_ms: 6.71, remaining_cm: 9000, phase: "cruising", loco_count: 2, helpers: [{ id: "HA", facing: 1 }] },
    { active: true, id: "LB", mode: "cruise", target_ms: 8.94, phase: "cruising" },
    { active: false, id: "LC", mode: "auto_stop", phase: "arrived", reason: "at the destination", ended: 90 },
];

test("autopilot.js: per-train status from world.autopilots (lead, helper, older single block)", () => {
    const w = { autopilots: LIST, autopilot: LIST[1] };
    assert.strictEqual(AP.activeAutopilots(w).length, 2);
    assert.strictEqual(AP.multiLabel(w), "Active autopilots (2)");
    assert.strictEqual(AP.multiLabel({ autopilots: [LIST[0]] }), "");
    assert.match(AP.statusForWorld(w, "LA", 100).text, /^Auto-stop · 15 mph/);
    assert.match(AP.statusForWorld(w, "ha", 100).text, /Auto-stop/, "helper finds its train");
    assert.match(AP.statusForWorld(w, "LB", 100).text, /^Cruise · 20 mph/);
    const c = AP.statusForWorld(w, "LC", 100);
    assert.ok(!c.active && /arrived/.test(c.text));
    const d = AP.statusForWorld(w, "LD", 100);
    assert.strictEqual(d.text, "Autopilot off", "a loco with no autopilot is just off (not 'driving another loco')");
    assert.strictEqual(d.others, 2);
    assert.match(AP.statusForWorld(w, ["X1", "LB"], 100).text, /Cruise/, "any id of the train");
    // older RRWorld: only world.autopilot
    const old = { autopilot: { active: true, id: "LA", mode: "cruise", target_ms: 5, phase: "cruising" } };
    assert.strictEqual(AP.autopilotList(old).length, 1);
    assert.match(AP.statusForWorld(old, "LA", 1).text, /Cruise/);
    assert.strictEqual(AP.statusForWorld(old, "LB", 1).text, "Autopilot off");
    assert.deepStrictEqual(AP.autopilotList({ autopilot: { active: false } }), []);
    assert.deepStrictEqual(AP.buildDisengageAll().args, { action: "disengage", all: true });
});

test("autopilot.js: routeIsAutoStopTrain / autoStopsForRoute with several autopilots", () => {
    const w = { autopilots: LIST.concat([{ active: true, id: "LD", mode: "auto_stop", phase: "cruising" }]) };
    const consist = { LA: ["LA", "A1", "HA"], LB: ["LB", "B1"], LD: ["LD", "D1"] };
    const of = (id) => consist[id] || [id];
    assert.deepStrictEqual(AP.autoStopsForRoute(w, ["A1"], of).map((a) => a.id), ["LA"]);
    assert.deepStrictEqual(AP.autoStopsForRoute(w, ["HA"], of).map((a) => a.id), ["LA"], "helper loco");
    assert.deepStrictEqual(AP.autoStopsForRoute(w, ["B1", "LB"], of), [], "B is on cruise, not a route auto-stop");
    assert.deepStrictEqual(AP.autoStopsForRoute(w, ["D1"], of).map((a) => a.id), ["LD"]);
    assert.deepStrictEqual(AP.autoStopsForRoute(w, ["LC"], of), [], "ended auto-stop");
    assert.strictEqual(AP.routeIsAutoStopTrain(w.autopilots[0], ["D1"], of("LA")), false);
});

async function loadApUi(me, list) {
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "autopilot-ui.js"), "utf8");
    const sent = [], confirms = [];
    const win = { RailAutopilot: AP, localStorage: { getItem: () => "20", setItem() {} }, confirm: (m) => { confirms.push(m); return true; } };
    const doc = fakeDom();
    doc.body.contains = () => true;
    const fetchStub = () => Promise.resolve({ ok: true, json: () => Promise.resolve(me) });
    const fn = new Function("window", "document", "fetch", "setInterval", "localStorage", src);
    fn(win, doc, fetchStub, () => 0, win.localStorage);
    const frames = { LA: ["LA", "A1", "HA"], LB: ["LB", "B1"], LD: ["LD", "D1"], LE: ["LE"] };
    const owner = {};
    Object.keys(frames).forEach((k) => frames[k].forEach((id) => { owner[id] = k; }));
    const world = { t: 100, host: true, features: { autopilot: true, engines: true }, autopilots: list, autopilot: list[0] };
    const ui = win.RailAutopilotUI.create({
        getWorld: () => world, frameById: (id) => (owner[id] ? { id } : null), frameTitle: (f) => "Loco " + f.id,
        consistOf: (f) => ({ cars: frames[owner[f.id]].map((id) => ({ id })) }), canCommand: () => true,
        features: () => world.features, setHint() {},
        sendCommand: (cmd, args) => { sent.push({ cmd, args }); return Promise.resolve({}); },
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    return { ui, doc, sent, confirms, world };
}

test("autopilot-ui: each loco panel shows its own train; 2+ active -> 'Active autopilots (N)' + Disengage all", async () => {
    const { ui, doc, sent } = await loadApUi({ local: true }, LIST);
    const pA = doc.createElement("div"), pB = doc.createElement("div"), pE = doc.createElement("div");
    ui.addEnginePanel(pA, { id: "LA", loco: true });
    ui.addEnginePanel(pB, { id: "LB", loco: true });
    ui.addEnginePanel(pE, { id: "LE", loco: true });
    const badge = (p) => all(p, (n) => /ap-badge/.test(n.className))[0].textContent;
    assert.match(badge(pA), /Auto-stop/);
    assert.match(badge(pB), /Cruise · 20 mph/);
    assert.strictEqual(badge(pE), "Autopilot off");
    const multi = all(pE, (n) => /ap-multi/.test(n.className))[0];
    assert.ok(!multi.hidden);
    assert.match(multi.textContent, /Active autopilots \(2\)/);
    // the Disengage button of each panel follows that train only
    assert.strictEqual(btn(pA, /^Disengage$/).disabled, false);
    assert.strictEqual(btn(pE, /^Disengage$/).disabled, true, "E is not on autopilot");
    btn(pB, /^Disengage$/).listeners.click();
    assert.deepStrictEqual(sent[0].args, { action: "disengage", id: "LB" });
    btn(pE, /^Disengage all$/).listeners.click();
    assert.deepStrictEqual(sent[1].args, { action: "disengage", all: true });
});

test("autopilot-ui: view-only links see the count read-only (no Disengage all)", async () => {
    const { ui, doc, sent } = await loadApUi({ local: false, role: "view" }, LIST);
    const p = doc.createElement("div");
    ui.addEnginePanel(p, { id: "LA", loco: true });
    assert.strictEqual(buttons(p).length, 0);
    const multi = all(p, (n) => /ap-multi/.test(n.className))[0];
    assert.match(multi.textContent, /Active autopilots \(2\)view only/);
    assert.strictEqual(sent.length, 0);
});

test("autopilot-ui: one train on autopilot -> no multi pill; it appears when a second engages", async () => {
    const one = [LIST[0]];
    const h = await loadApUi({ local: true }, one);
    const p = h.doc.createElement("div");
    h.ui.addEnginePanel(p, { id: "LA", loco: true });
    const multi = all(p, (n) => /ap-multi/.test(n.className))[0];
    assert.ok(multi.hidden);
    assert.ok(!btn(p, /Disengage all/));
    h.world.autopilots = LIST;
    h.ui.refresh();
    assert.ok(!multi.hidden);
    assert.ok(btn(p, /Disengage all/));
    h.world.autopilots = [LIST[1]];
    h.ui.refresh();
    assert.ok(multi.hidden && !btn(p, /Disengage all/));
});

test("autopilot-ui: clearing routes only touches their own trains' auto-stops; Clear all asks once", async () => {
    const list = LIST.concat([{ active: true, id: "LD", mode: "auto_stop", phase: "cruising" }]);
    let h = await loadApUi({ local: true }, list);
    h.ui.onRouteClear({ trainId: "B1" });   // B is on cruise
    h.ui.onRouteClear({ trainId: "LE" });   // E has no autopilot
    assert.strictEqual(h.confirms.length + h.sent.length, 0);
    h.ui.onRouteClear({ trainId: "A1" });
    assert.strictEqual(h.confirms.length, 1);
    assert.deepStrictEqual(h.sent.map((c) => c.args), [{ action: "disengage", id: "LA" }], "only A");
    h = await loadApUi({ local: true }, list);
    h.ui.onRoutesClear([{ trainId: "LA" }, { trainId: "LB" }, { trainId: "D1" }, { trainId: "LE" }]);
    assert.strictEqual(h.confirms.length, 1, "one question for all");
    assert.match(h.confirms[0], /Auto-stop is driving 2 of these trains \(Loco LA, Loco LD\)/);
    assert.deepStrictEqual(h.sent.map((c) => c.args.id), ["LA", "LD"]);
    // view-only: never asks, never sends
    h = await loadApUi({ local: false, role: "view" }, list);
    h.ui.onRoutesClear([{ trainId: "LA" }, { trainId: "LD" }]);
    assert.strictEqual(h.confirms.length + h.sent.length, 0);
    // route pill status
    h = await loadApUi({ local: true }, list);
    assert.strictEqual(h.ui.routeStatus({ trainId: "A1" }), "auto-stop 15 mph");
    assert.strictEqual(h.ui.routeStatus({ trainId: "LB" }), "cruise 20 mph");
    assert.strictEqual(h.ui.routeStatus({ trainId: "LE" }), "");
});

test("bridge: disengage all / id 'all' / by id", () => {
    const os = require("os");
    const makeBridge = require("../bridge.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-ap39-"));
    try {
        const b = makeBridge(dir);
        assert.deepStrictEqual(b.buildCommand({ cmd: "autopilot", args: { action: "disengage", all: true } }).args, { action: "disengage", all: true });
        assert.deepStrictEqual(b.buildCommand({ cmd: "autopilot", args: { action: "disengage", id: "all" } }).args, { action: "disengage", all: true });
        assert.deepStrictEqual(b.buildCommand({ cmd: "autopilot", args: { action: "disengage", id: "ab12", all: false } }).args, { action: "disengage", id: "AB12" });
        assert.throws(() => b.buildCommand({ cmd: "autopilot", args: { action: "disengage", all: "yes" } }), /all/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});


test("XZX-43: map.js openHit keeps the else-if chain, so each hit kind opens its own panel", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "map.js"), "utf8");
    const m = src.match(/function openHit\(hit\) \{[\s\S]*?\n    \}/);
    assert.ok(m, "openHit found in map.js");
    const names = ["openSwitch", "openEngine", "openCar", "openIndustry", "openFacility", "openPlayer"];
    const run = (kind, id, routeUI) => {
        const calls = [];
        const stubs = names.map((n) => () => calls.push(n));
        const openHit = new Function(...names, "routeUI", m[0] + "\nreturn openHit;")(...stubs, routeUI);
        openHit({ kind, item: { id } });
        return calls;
    };
    const focus = [];
    const routeUI = { focusTrain(id) { focus.push(id); return true; } };
    assert.deepStrictEqual(run("switch", "S1", routeUI), ["openSwitch"]);
    assert.deepStrictEqual(run("industry", "I1", routeUI), ["openIndustry"]);
    assert.deepStrictEqual(run("facility", "F1", routeUI), ["openFacility"]);
    assert.deepStrictEqual(run("engine", "L1", routeUI), ["openEngine"]);
    assert.deepStrictEqual(run("car", "C1", routeUI), ["openCar"]);
    assert.deepStrictEqual(run("player", "P1", routeUI), ["openPlayer"]);
    assert.deepStrictEqual(focus, ["L1", "C1"], "only engines/cars focus their route");
    assert.deepStrictEqual(run("switch", "S1", null), ["openSwitch"], "works before routeUI exists");
});
