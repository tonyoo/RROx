// XZX-37 multi-loco MU sync, map side: node --test RRMap/tests/mu.test.js
// world.mu lookup, helper notes (inverted helpers), badges, the mu_sync payload and its bridge validation,
// the multi-loco count in the cruise / auto-stop badge, and view-only permission gating of the toggle.
// Writes only to a temp folder (never the live bridge).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const MU = require("../public/mu.js");
const AP = require("../public/autopilot.js");
const makeBridge = require("../bridge.js");

function world(extra) {
    return Object.assign({
        t: 100, host: true, features: { mu_sync: true, engines: true, autopilot: true },
        frames: [{ id: "L1", loco: true, name: "Mogul" }, { id: "L2", loco: true, name: "Pusher" }, { id: "L3", loco: true }],
        mu: { allowed: true, default: true, consists: [
            { enabled: true, driven: false, count: 2, locos: [{ id: "L1", facing: 1 }, { id: "L2", facing: -1 }] },
        ] },
        autopilot: { active: false },
    }, extra || {});
}

test("consistFor: finds the train of a loco (any case), null for a single loco or an old build", () => {
    const w = world();
    const c = MU.consistFor(w, "l2");
    assert.ok(c);
    assert.strictEqual(c.count, 2);
    assert.strictEqual(c.index, 1);
    assert.strictEqual(MU.consistFor(w, "L3"), null);
    assert.strictEqual(MU.consistFor({ frames: [] }, "L1"), null, "a pre-XZX-37 world.json has no mu block");
});

test("helpers: numbered in chain order, inverted relative to the selected loco", () => {
    const w = world();
    const h1 = MU.helpers(MU.consistFor(w, "L1"), (id) => (id === "L2" ? "Pusher" : ""));
    assert.deepStrictEqual(h1.map((h) => h.text), ["#2 Pusher inverted"]);
    const h2 = MU.helpers(MU.consistFor(w, "L2"));
    assert.deepStrictEqual(h2.map((h) => [h.text, h.rel]), [["#1 inverted", -1]]);
    // three locos: same-facing helper is not inverted, from either end
    w.mu.consists[0] = { enabled: true, count: 3, locos: [{ id: "L1", facing: 1 }, { id: "L2", facing: -1 }, { id: "L3", facing: 1 }] };
    assert.deepStrictEqual(MU.helpers(MU.consistFor(w, "L3")).map((h) => h.text), ["#1", "#2 inverted"]);
    assert.deepStrictEqual(MU.helpers(MU.consistFor(w, "L2")).map((h) => h.text), ["#1 inverted", "#3 inverted"]);
});

test("badges: MU synced (N locos), off, driven by the autopilot; notes name the helpers", () => {
    const w = world();
    const c = MU.consistFor(w, "L1");
    assert.deepStrictEqual(MU.statusFor(c), { text: "MU synced (2 locos)", cls: "on", show: true });
    assert.match(MU.noteFor(c), /follow on #2 inverted\. \(inverted = coupled the other way round/);
    w.mu.consists[0].enabled = false;
    assert.match(MU.statusFor(MU.consistFor(w, "L1")).text, /^MU off \(2 locos/);
    assert.match(MU.noteFor(MU.consistFor(w, "L1")), /^Not synced: #2 inverted\.$/);
    w.mu.consists[0].enabled = true; w.mu.consists[0].driven = true;
    assert.match(MU.statusFor(MU.consistFor(w, "L1")).text, /autopilot driving all/);
    assert.strictEqual(MU.statusFor(null).show, false);
});

test("cruise / auto-stop badge shows the loco count, also on the helper's panel", () => {
    const ap = { active: true, id: "L1", mode: "cruise", target_ms: 6.7056, phase: "cruising", loco_count: 2, helpers: [{ id: "L2", facing: -1 }] };
    assert.strictEqual(AP.statusFor(ap, "L1").text, "Cruise \u00b7 15 mph \u00b7 2 locos \u00b7 cruising");
    assert.strictEqual(AP.statusFor(ap, "l2").active, true, "the helper's panel shows the train's cruise");
    assert.match(AP.statusFor(Object.assign({}, ap, { mode: "auto_stop", remaining_cm: 30480 }), "L1").text, /Auto-stop \u00b7 15 mph \u00b7 1,000 ft to go \u00b7 2 locos/);
    assert.doesNotMatch(AP.statusFor(Object.assign({}, ap, { loco_count: 1, helpers: [] }), "L1").text, /locos/);
    assert.strictEqual(AP.statusFor(ap, "L3").other, true);
});

test("payload: buildToggle and the bridge's mu_sync validation", () => {
    assert.deepStrictEqual(MU.buildToggle("L1", false), { cmd: "mu_sync", args: { id: "L1", enabled: false } });
    assert.ok(MU.buildToggle("", true).error);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-mu-"));
    try {
        const b = makeBridge(dir);
        assert.deepStrictEqual(b.buildCommand({ cmd: "mu_sync", args: { id: "ab12", enabled: true } }), { cmd: "mu_sync", args: { id: "AB12", enabled: true } });
        assert.deepStrictEqual(b.buildCommand({ cmd: "mu_sync", args: { id: "AB12", enabled: false } }).args.enabled, false);
        assert.throws(() => b.buildCommand({ cmd: "mu_sync", args: { id: "AB12", enabled: "yes" } }), /bad mu_sync enabled/);
        assert.throws(() => b.buildCommand({ cmd: "mu_sync", args: { id: "zz!", enabled: true } }), /bad id/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("whyNot: view-only, not hosting, old RRWorld build", () => {
    assert.match(MU.whyNot({ role: "view" }, true, { mu_sync: true }), /View-only/);
    assert.match(MU.whyNot({ local: true }, false, { mu_sync: true }), /host/);
    assert.match(MU.whyNot({ role: "full" }, true, {}), /XZX-37/);
    assert.strictEqual(MU.whyNot({ role: "full" }, true, { mu_sync: true }), "");
});

// ---- the MU box on a tiny fake DOM ----
function fakeDom() {
    function node(tag) {
        return { tagName: String(tag).toUpperCase(), children: [], className: "", textContent: "", attrs: {}, listeners: {}, disabled: false,
            style: {}, title: "",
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
async function loadUi(me, w) {
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "mu-ui.js"), "utf8");
    const sent = [];
    const win = { RailMU: MU };
    const doc = fakeDom();
    const fetchStub = () => Promise.resolve({ ok: true, json: () => Promise.resolve(me) });
    let tick = null;
    const fn = new Function("window", "document", "fetch", "setInterval", src);
    fn(win, doc, fetchStub, (f) => { tick = f; return 0; });
    const ui = win.RailMUUI.create({
        getWorld: () => w, canCommand: () => true, features: () => w.features, setHint() {},
        frameById: (id) => w.frames.find((f) => f.id === id), frameTitle: (f) => f.name || "",
        sendCommand: (cmd, args, opts) => { sent.push({ cmd, args, opts }); return Promise.resolve({}); },
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    return { ui, doc, sent, tick: () => tick && tick() };
}

test("permission gating: view-only links see the MU status but no switch", async () => {
    const w = world();
    const { ui, doc } = await loadUi({ local: false, role: "view" }, w);
    const panel = doc.createElement("div");
    ui.addEnginePanel(panel, { id: "L1", loco: true });
    assert.strictEqual(all(panel, (n) => n.tagName === "BUTTON").length, 0, "no toggle");
    const badge = all(panel, (n) => /ap-badge/.test(n.className))[0];
    assert.strictEqual(badge.textContent, "MU synced (2 locos)");
    assert.ok(all(panel, (n) => n.textContent === "MU sync (2 locos)").length === 1, "title with the count");
    assert.ok(all(panel, (n) => /#2 Pusher inverted/.test(n.textContent)).length === 1, "helper note");
});

test("full / local: the Sync locos (MU) switch sends mu_sync and follows world.mu", async () => {
    for (const me of [{ local: false, role: "full" }, { local: true }]) {
        const w = world();
        const { ui, doc, sent, tick } = await loadUi(me, w);
        const panel = doc.createElement("div");
        ui.addEnginePanel(panel, { id: "L1", loco: true });
        const btn = all(panel, (n) => n.tagName === "BUTTON")[0];
        assert.strictEqual(btn.textContent, "Sync locos (MU): ON");
        assert.strictEqual(btn.attrs["aria-pressed"], "true");
        assert.ok(!btn.disabled);
        btn.listeners.click();
        assert.deepStrictEqual(sent[0].cmd, "mu_sync");
        assert.deepStrictEqual(sent[0].args, { id: "L1", enabled: false });
        assert.ok(btn.disabled, "disabled until the game answers");
        w.mu.consists[0].enabled = false;   // the next world.json
        tick();
        assert.strictEqual(btn.textContent, "Sync locos (MU): OFF");
        assert.ok(!btn.disabled);
        assert.match(all(panel, (n) => /ap-badge/.test(n.className))[0].textContent, /^MU off/);
        // while the autopilot drives the train the switch waits
        w.mu.consists[0].driven = true; w.mu.consists[0].enabled = true;
        tick();
        assert.ok(btn.disabled);
        assert.match(btn.title, /autopilot/);
    }
});

test("single loco: no MU box; route panel shows the box for a multi-loco train", async () => {
    const w = world();
    const { ui, doc } = await loadUi({ local: true }, w);
    const panel = doc.createElement("div");
    ui.addEnginePanel(panel, { id: "L3", loco: true });
    const box = all(panel, (n) => /mu-sync/.test(n.className))[0];
    assert.strictEqual(box.style.display, "none");
    const rpanel = doc.createElement("div");
    ui.routeExtras(rpanel, { trainInfo: { consist: { cars: [{ id: "C1" }, { id: "L2", loco: true }, { id: "L1", loco: true }] } } });
    const rbox = all(rpanel, (n) => /mu-sync/.test(n.className))[0];
    assert.ok(rbox && rbox.style.display !== "none");
    assert.ok(all(rpanel, (n) => /#1 Mogul inverted/.test(n.textContent)).length === 1, "seen from L2, the lead runs inverted");
    const r2 = doc.createElement("div");
    ui.routeExtras(r2, { trainInfo: { consist: { cars: [{ id: "L3", loco: true }] } } });
    assert.strictEqual(r2.children.length, 0, "no box for a single-loco train");
});
