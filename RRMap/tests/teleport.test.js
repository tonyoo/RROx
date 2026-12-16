// XZX-60: teleport ground estimate on the map (map.js teleportGroundZ / playerZ, straight from the source) and
// the bridge passing the optional ground_z hint.
// Usage: node --test RRMap/tests/teleport.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const makeBridge = require("../bridge.js");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "map.js"), "utf8").replace(/\r\n/g, "\n");
function slice(from, to) {
    const a = src.indexOf(from), b = src.indexOf(to, src.indexOf(from));
    assert.ok(a >= 0 && b > a, "map.js block " + from);
    return src.slice(a, b);
}
const geom = slice("    function num(v) {", "    // Slope (%) of the piece");
const tp = slice("    function playerZ() {", "    function applyFollow()");

function make(world, tracks) {
    const code = geom + "\n" + tp + "\nreturn { playerZ: playerZ, teleportGroundZ: teleportGroundZ };";
    return new Function("world", "tracks", code)(world, tracks);
}
function piece(ax, ay, az, bx, by, bz) {
    return { start: { x: ax, y: ay, z: az }, end: { x: bx, y: by, z: bz },
        start_tangent: { x: bx - ax, y: by - ay, z: bz - az }, end_tangent: { x: bx - ax, y: by - ay, z: bz - az } };
}

test("ground estimate: a click beside a hill track gets the track height, not the player's", () => {
    const world = { players: [{ x: 0, y: 0, z: 1000 }] };
    const tracks = { tracks: [piece(58000, -2000, 6000, 62000, 2000, 6000)] };
    const m = make(world, tracks);
    const z = m.teleportGroundZ(60000, 300);
    assert.ok(Math.abs(z - 6000) < 1, "z " + z);
});

test("ground estimate: sloping track is interpolated along the spline", () => {
    const m = make({ players: [] }, { tracks: [piece(0, 0, 0, 10000, 0, 1000)] });
    const z = m.teleportGroundZ(5000, 200);
    assert.ok(Math.abs(z - 500) < 30, "z " + z);
});

test("ground estimate: far from anything known, the highest known point within 150 m (above, so he drops)", () => {
    const tracks = { tracks: [piece(50000, 8000, 3000, 54000, 8000, 3000), piece(60000, 12000, 9000, 64000, 12000, 9000)] };
    const m = make({ players: [] }, tracks);
    assert.strictEqual(m.teleportGroundZ(61000, 0), 9000);
});

test("ground estimate: industries count; nothing known at all gives null", () => {
    const m = make({ industries: [{ x: 1000, y: 1000, z: 4200 }] }, null);
    assert.strictEqual(m.teleportGroundZ(1200, 1000), 4200);
    assert.strictEqual(make({}, null).teleportGroundZ(0, 0), null);
});

test("playerZ: the local player when marked, else the first player", () => {
    assert.strictEqual(make({ players: [{ z: 10 }, { z: 20, local: true }] }, null).playerZ(), 20);
    assert.strictEqual(make({ players: [{ z: 10 }, { z: 20 }] }, null).playerZ(), 10);
    assert.strictEqual(make({ players: [] }, null).playerZ(), 0);
});

test("teleport click sends ground_z and the hint no longer says the game adds 500", () => {
    assert.ok(src.includes("tpArgs.ground_z = Math.round(gz * 10) / 10;"));
    assert.ok(!src.includes("The game adds 500 to Z."));
});

test("bridge: teleport passes a finite ground_z and drops a bad one; x/y/z unchanged", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-tp-"));
    try {
        const b = makeBridge(dir);
        assert.deepStrictEqual(b.buildCommand({ cmd: "teleport", args: { x: 1, y: 2, z: 3, ground_z: 6000.5 } }).args,
            { x: 1, y: 2, z: 3, ground_z: 6000.5 });
        assert.deepStrictEqual(b.buildCommand({ cmd: "teleport", args: { x: 1, y: 2, z: 0 } }).args, { x: 1, y: 2, z: 0 });
        assert.deepStrictEqual(b.buildCommand({ cmd: "teleport", args: { x: 1, y: 2, z: 3, ground_z: "abc" } }).args, { x: 1, y: 2, z: 3 });
        assert.throws(() => b.buildCommand({ cmd: "teleport", args: { x: 1, y: 2 } }), /bad teleport/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
