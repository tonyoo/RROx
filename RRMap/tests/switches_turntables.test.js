// XZX-62 switch and turntable drawing tests: node --test RRMap/tests/switches_turntables.test.js
// Pulls the XZX-62 helpers straight out of the map.js source and runs them on synthetic data and on the
// Aurora Falls / Lake Valley snapshots when they are available (AURORA_TRACKS / LAKE_TRACKS env, or the
// sample folders used while developing).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const mapPath = process.argv[2] && !process.argv[2].startsWith("-") ? process.argv[2] : path.join(__dirname, "..", "public", "map.js");
const src = fs.readFileSync(mapPath, "utf8").replace(/\r\n/g, "\n");

function slice(from, to) {
    const a = src.indexOf(from), b = src.indexOf(to, a + 1);
    assert.ok(a >= 0 && b > a, "map.js block not found: " + from);
    return src.slice(a, b);
}

// Turntable + crossing helpers, and the switch geometry builder.
const ttBlock = slice("    // ---- Turntables (XZX-62)", "    // ---- Switch orientation");
const crossBlock = slice("    // Second rail of a crossing:", "    function drawBumper(");
const swBlock = slice("    var showSwitchLegs = true;", "    function switchLayout(");

function makeApi(tracksObj) {
    const code = "var tracks = TRACKS;\n" + crossBlock + ttBlock + swBlock +
        "\nreturn { crossingSecondRail, turntableGeom, switchGeoms, switchKind, isCrossing };";
    return new Function("TRACKS", code)(tracksObj);
}

const deg = (r) => r * 180 / Math.PI;
const ang = (a, b) => deg(Math.atan2(b.y - a.y, b.x - a.x));
const axisDiff = (u, v) => { let d = (u - v) % 180; if (d > 90) d -= 180; if (d < -90) d += 180; return Math.abs(d); };
const dirDiff = (u, v) => { let d = (u - v) % 360; if (d > 180) d -= 360; if (d < -180) d += 360; return Math.abs(d); };

function track(id, cls, a, b, extra) {
    return Object.assign({ id, "class": cls, switch: /switch/.test(cls), start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] },
        start_tangent: { x: b[0] - a[0], y: b[1] - a[1] }, end_tangent: { x: b[0] - a[0], y: b[1] - a[1] },
        connections: { start1: null, end1: null, end2: null, end3: null } }, extra || {});
}

// ---- crossings ----
test("cross90 second rail is the piece turned 90 degrees about its middle", () => {
    const api = makeApi({ tracks: [] });
    const t = track("X", "BP_SplineTrack_914_switch_cross90_C", [0, 0], [382, 0]);
    const r = api.crossingSecondRail(t);
    assert.ok(Math.abs(r.a.x - 191) < 1e-6 && Math.abs(r.b.x - 191) < 1e-6);
    assert.ok(Math.abs(Math.abs(r.a.y) - 191) < 1e-6 && Math.abs(r.b.y - r.a.y) - 382 < 1e-6);
    assert.ok(axisDiff(ang(r.a, r.b), 90) < 1e-6);
});

test("cross45 second rail is turned -45 degrees (matches the Lake Valley cross45 neighbours)", () => {
    const api = makeApi({ tracks: [] });
    const t = track("X", "BP_SplineTrack_914_switch_cross45_C", [0, 0], [600, 0]);
    const r = api.crossingSecondRail(t);
    assert.ok(axisDiff(ang(r.a, r.b), -45) < 1e-6, "angle " + ang(r.a, r.b));
    const mx = (r.a.x + r.b.x) / 2, my = (r.a.y + r.b.y) / 2;
    assert.ok(Math.abs(mx - 300) < 1e-6 && Math.abs(my) < 1e-6, "middle unchanged");
});

test("crossing with missing ends gives no second rail", () => {
    const api = makeApi({ tracks: [] });
    assert.strictEqual(api.crossingSecondRail({ "class": "cross90" }), null);
});

// ---- turntables ----
test("turntable centre and radius come from the deck spline, deck angle = yaw + relative_yaw", () => {
    const deck = track("D", "BP_SplineTrack_914_turntable_C", [1000, -632], [1000, 632]);
    const api = makeApi({ tracks: [deck] });
    const g = api.turntableGeom({ id: "T", "class": "BP_turntable_steel_wooddeck_C", x: 1000, y: 0 - 632 - 0, yaw: 0, relative_yaw: 90, spline_id: "D" });
    assert.strictEqual(g.source, "spline");
    assert.ok(Math.abs(g.cx - 1000) < 1e-6 && Math.abs(g.cy) < 1e-6);
    assert.ok(Math.abs(g.radius - 632) < 1e-6);
    assert.ok(axisDiff(deg(g.deck), 90) < 1e-6);
});

test("turntable without its deck spline uses the RROx radius and puts the centre one radius from the actor at yaw - 90", () => {
    const api = makeApi({ tracks: [] });
    // actor yaw 90 -> centre is at yaw - 90 = 0, i.e. +X from the actor
    const small = api.turntableGeom({ id: "T", "class": "BP_turntable_steel_wooddeck_C", x: 0, y: 0, yaw: 90, relative_yaw: 0, spline_id: null });
    assert.strictEqual(small.source, "actor");
    assert.strictEqual(small.radius, 625);
    assert.ok(Math.abs(small.cx - 625) < 1e-6 && Math.abs(small.cy) < 1e-6);
    const big = api.turntableGeom({ id: "T2", "class": "BP_Turntable_PineValleyEnginehouse_C", x: 0, y: 0, yaw: 0, relative_yaw: 0 });
    assert.strictEqual(big.radius, 800);
    assert.ok(Math.abs(big.cx) < 1e-6 && Math.abs(big.cy + 800) < 1e-6, "yaw 0 -> yaw-90 = -90 -> -Y");
});

test("turntable deck follows relative_yaw", () => {
    const api = makeApi({ tracks: [] });
    const g = api.turntableGeom({ "class": "BP_turntable_C", x: 0, y: 0, yaw: -125.7, relative_yaw: 90 });
    assert.ok(axisDiff(deg(g.deck), -35.7) < 1e-6);
    const none = api.turntableGeom({ "class": "BP_turntable_C", x: 0, y: 0 });
    assert.ok(none && isFinite(none.deck));
});

// ---- switches ----
// Left-hand switch: exported spline is the diverging leg, so its chord is ~5.7 degrees off the toe direction.
function leftSwitch(tangentAngleDeg) {
    const a = tangentAngleDeg * Math.PI / 180;
    const fx = Math.cos(a), fy = Math.sin(a), rx = -fy, ry = fx;
    const toe = [5000, -2000];
    const end = [toe[0] + fx * 1863 - rx * 185, toe[1] + fy * 1863 - ry * 185];
    return track("L", "BP_SplineTrack_914_switch_left_C", toe, end, { start_tangent: { x: fx * 1000, y: fy * 1000 } });
}

test("left-hand and 3-way switches face along the start tangent, not the chord", () => {
    for (const base of [0, 45, 144.3, -35.7, 170]) {
        const l = leftSwitch(base);
        const three = Object.assign({}, l, { id: "W", "class": "BP_SplineTrack_914_switch_3way_right_C" });
        const api = makeApi({ tracks: [l, three] });
        const g = api.switchGeoms();
        for (const id of ["L", "W"]) {
            const geo = g.get(id);
            const f = deg(Math.atan2(geo.fy, geo.fx));
            assert.ok(dirDiff(f, base) < 1e-6, id + " faces " + f + ", expected " + base);
            assert.ok(Math.abs(Math.hypot(geo.fx, geo.fy) - 1) < 1e-9);
        }
    }
});

test("right-hand and mirror switches keep their facing; missing tangent falls back to the chord", () => {
    const r = track("R", "BP_SplineTrack_914_switch_right_mirror_C", [0, 0], [0, 1879], { start_tangent: { x: 0, y: 500 } });
    const noTan = track("N", "BP_SplineTrack_914_switch_right_C", [0, 0], [1879, 0], { start_tangent: null });
    const api = makeApi({ tracks: [r, noTan] });
    const g = api.switchGeoms();
    assert.ok(dirDiff(deg(Math.atan2(g.get("R").fy, g.get("R").fx)), 90) < 1e-6);
    assert.strictEqual(g.get("R").kind, "right");
    assert.ok(dirDiff(deg(Math.atan2(g.get("N").fy, g.get("N").fx)), 0) < 1e-6);
});

test("switch kinds: left mirror is left-hand, 3-way is 3-way, crossings are not switches here", () => {
    const api = makeApi({ tracks: [] });
    assert.strictEqual(api.switchKind("BP_SplineTrack_914_switch_left_mirror_C"), "left");
    assert.strictEqual(api.switchKind("BP_SplineTrack_914_switch_3way_right_C"), "threeway");
    assert.strictEqual(api.switchKind("BP_SplineTrack_914_switch_right_mirror_noballast_C"), "right");
    const c = track("C", "BP_SplineTrack_914_switch_cross90_C", [0, 0], [382, 0]);
    const g = makeApi({ tracks: [c] }).switchGeoms();
    assert.strictEqual(g.size, 0);
});

// ---- live snapshots ----
function loadSnapshot(envName, fallback) {
    for (const p of [process.env[envName], fallback]) {
        if (p && fs.existsSync(p)) {
            const dir = fs.statSync(p).isDirectory() ? p : path.dirname(p);
            const tp = fs.statSync(p).isDirectory() ? path.join(p, "world_tracks.json") : p;
            try {
                return { tracks: JSON.parse(fs.readFileSync(tp, "utf8")), world: JSON.parse(fs.readFileSync(path.join(dir, "world.json"), "utf8")) };
            } catch (e) { /* skip */ }
        }
    }
    return null;
}
const snaps = [
    ["Aurora Falls", loadSnapshot("AURORA_TRACKS", "/workspace/xzx62/after/bridge")],
    ["Lake Valley", loadSnapshot("LAKE_TRACKS", "/workspace/xzx62/lake/bridge")]
].filter((s) => s[1]);

for (const [name, snap] of snaps) {
    test(name + ": every switch faces along its start tangent", () => {
        const api = makeApi(snap.tracks);
        const g = api.switchGeoms();
        let n = 0;
        for (const t of snap.tracks.tracks) {
            if (!t.switch || /cross/i.test(t["class"]) || !t.start_tangent) continue;
            const geo = g.get(String(t.id));
            if (!geo) continue;
            n++;
            const want = deg(Math.atan2(t.start_tangent.y, t.start_tangent.x));
            assert.ok(dirDiff(deg(Math.atan2(geo.fy, geo.fx)), want) < 1e-6, t.id + " " + t["class"]);
        }
        assert.ok(n > 10, "switches checked: " + n);
    });

    test(name + ": turntable pit is centred on the deck spline and the deck lies along it", () => {
        const api = makeApi(snap.tracks);
        const byId = new Map(snap.tracks.tracks.map((t) => [String(t.id), t]));
        assert.ok(snap.world.turntables.length >= 1);
        for (const tt of snap.world.turntables) {
            const g = api.turntableGeom(tt);
            const sp = byId.get(String(tt.spline_id));
            assert.ok(g && sp, "turntable geometry");
            assert.strictEqual(g.source, "spline");
            assert.ok(Math.hypot(g.cx - (sp.start.x + sp.end.x) / 2, g.cy - (sp.start.y + sp.end.y) / 2) < 1e-6);
            assert.ok(axisDiff(deg(g.deck), ang(sp.start, sp.end)) < 0.1, "deck angle");
            assert.ok(Math.hypot(g.cx - tt.x, g.cy - tt.y) > g.radius * 0.9, "actor is on the rim, centre is not the actor");
        }
    });

    test(name + ": crossing second rails line up with the rails that meet the crossing sideways", () => {
        const api = makeApi(snap.tracks);
        const byId = new Map(snap.tracks.tracks.map((t) => [String(t.id), t]));
        let checked = 0;
        for (const t of snap.tracks.tracks) {
            if (!/cross/i.test(t["class"]) || !t.start || !t.end) continue;
            const rail = api.crossingSecondRail(t);
            const railAng = ang(rail.a, rail.b);
            const m = { x: (t.start.x + t.end.x) / 2, y: (t.start.y + t.end.y) / 2 };
            const own = ang(t.start, t.end);
            for (const k of ["end2", "end3"]) {
                const nb = byId.get(String((t.connections || {})[k]));
                if (!nb || !nb.start || !nb.end) continue;
                // the neighbour end that touches the crossing
                // slip / ladder pieces link to the next crossing piece sideways: use that piece's middle,
                // otherwise the neighbour end that touches the crossing
                let j;
                if (/cross/i.test(nb["class"])) j = { x: (nb.start.x + nb.end.x) / 2, y: (nb.start.y + nb.end.y) / 2 };
                else j = Math.hypot(nb.start.x - m.x, nb.start.y - m.y) < Math.hypot(nb.end.x - m.x, nb.end.y - m.y) ? nb.start : nb.end;
                const bearing = deg(Math.atan2(j.y - m.y, j.x - m.x));
                if (axisDiff(bearing, own) < 20) continue;   // lies along the exported rail, not the second one
                checked++;
                assert.ok(axisDiff(bearing, railAng) < 3, t.id + " " + k + " bearing " + bearing.toFixed(1) + " rail " + railAng.toFixed(1));
            }
        }
        assert.ok(checked > 0, "side connections checked");
    });
}
