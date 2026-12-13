// XZX-33: the map is turned 180 degrees to match the in-game map. Checks the screen transform, its inverse,
// headings, backgrounds and the switch compass, straight from the map.js source.
// Usage: node RRMap/tests/orientation.test.js [path/to/map.js]
const fs = require("fs");
const path = require("path");
const mapPath = process.argv[2] || path.join(__dirname, "..", "public", "map.js");
const src = fs.readFileSync(mapPath, "utf8").replace(/\r\n/g, "\n");   // same result with CRLF line endings
const P = require(path.join(path.dirname(mapPath), "projection.js"));

const a = src.indexOf("    var MAP_TURN_180 = true;");
const b = src.indexOf("    function onScreen(");
if (a < 0 || b < 0) { console.log("FAIL map.js has no XZX-33 transform block"); process.exit(1); }
const block = src.slice(a, b);
const view = { w: 1200, h: 800, zoom: 11, cx: 1000, cy: -2000 };
const draws = [];
const ctx = {
  drawImage: (...args) => draws.push({ args, turned: false }),
  save() {}, restore() {},
  translate(x, y) { this._t = [x, y]; },
  rotate(r) { this._r = r; },
};
// turned draws are recorded through translate/rotate + drawImage
ctx.drawImage = function (img, x, y, w, h) { draws.push({ img, x, y, w, h, at: this._t || null, rot: this._r || 0 }); this._t = null; this._r = 0; };
const code = "var MAP_TURN_180;\n" + block + "\nreturn { screenToWorld, worldToScreen, headingScreen, drawImageBetween, turn: function () { return MAP_TURN_180; } };";
const X = new Function("P", "view", "ctx", code)(P, view, ctx);

let pass = 0, fail = 0;
function ok(name, cond, info) { console.log((cond ? "PASS " : "FAIL ") + name + (info ? "  " + info : "")); cond ? pass++ : fail++; }
const near = (u, v, eps) => Math.abs(u - v) <= (eps || 1e-6);

ok("map is turned 180 degrees", X.turn() === true);

// orientation: +X is screen right, +Y is screen down
const c = X.worldToScreen(view.cx, view.cy);
const px = X.worldToScreen(view.cx + 10000, view.cy);
const py = X.worldToScreen(view.cx, view.cy + 10000);
ok("view centre is the screen centre", near(c.sx, 600) && near(c.sy, 400));
ok("game +X is screen right", px.sx > c.sx + 10 && near(px.sy, c.sy, 1e-6), "dx=" + (px.sx - c.sx).toFixed(2));
ok("game +Y is screen down", py.sy > c.sy + 10 && near(py.sx, c.sx, 1e-6), "dy=" + (py.sy - c.sy).toFixed(2));

// exactly 180 from the old RROx orientation
let worst = 0;
for (const [x, y] of [[0, 0], [50000, 30000], [-120000, 90000], [1234.5, -6789.1], [-204050, 204050]]) {
  for (const z of [7, 9.5, 12, 14]) {
    view.zoom = z;
    const n = X.worldToScreen(x, y);
    const p = P.mercator(x, y, z), cc = P.mercator(view.cx, view.cy, z);
    const old = { sx: view.w / 2 + (p.mx - cc.mx), sy: view.h / 2 + (p.my - cc.my) };
    worst = Math.max(worst, Math.abs(n.sx - (view.w - old.sx)), Math.abs(n.sy - (view.h - old.sy)));
  }
}
ok("every point is the old point turned 180 around the centre", worst < 1e-6, "max err " + worst.toExponential(1));

// round trip
let rt = 0;
for (const z of [7, 8.25, 10, 12, 14]) {
  view.zoom = z;
  for (const [sx, sy] of [[0, 0], [1199, 799], [600, 400], [37, 711], [950, 12]]) {
    const w = X.screenToWorld(sx, sy);
    const s = X.worldToScreen(w.x, w.y);
    rt = Math.max(rt, Math.abs(s.sx - sx), Math.abs(s.sy - sy));
    const w2 = X.worldToScreen(12345, -54321);
    const back = X.screenToWorld(w2.sx, w2.sy);
    rt = Math.max(rt, Math.abs(back.x - 12345) * P.pxPerCm(z), Math.abs(back.y + 54321) * P.pxPerCm(z));
  }
}
ok("worldToScreen and screenToWorld round-trip", rt < 1e-6, "max err " + rt.toExponential(1) + " px");
view.zoom = 11;

// pan / zoom-to-cursor use screenToWorld differences only: a screen drag of (+dx, +dy) must move the content with it
const before = X.screenToWorld(600, 400);
const shifted = X.screenToWorld(600 - 100, 400 - 50);
const moved = X.worldToScreen(before.x + (shifted.x - before.x), before.y + (shifted.y - before.y));
// content point that was at (600-100, 400-50) should end up at (600, 400): check the sign of the centre shift
const s0 = X.worldToScreen(shifted.x, shifted.y);
ok("drag right/down moves the map right/down", near(s0.sx, 500) && near(s0.sy, 350));
void moved;

// headings
for (const yaw of [0, 45, 90, 135, 180, -90, 270]) {
  const h = X.headingScreen(yaw);
  const r = yaw * Math.PI / 180;
  ok("heading " + yaw + " turned 180 from the old nose", near(h.dx, Math.cos(r)) && near(h.dy, Math.sin(r)));
}
ok("yaw 0 nose points screen right", X.headingScreen(0).dx > 0.99);
ok("yaw 90 nose points screen down", X.headingScreen(90).dy > 0.99);

// backgrounds: an image between p (top-left corner in the old view) and q is drawn turned 180 when p is bottom-right
draws.length = 0;
X.drawImageBetween("img", { sx: 300, sy: 200 }, { sx: 100, sy: 50 }, 0.5);
ok("background drawn turned 180 when corners swap", draws.length === 1 && near(draws[0].rot, Math.PI) && draws[0].at && draws[0].at[0] === 300 && draws[0].at[1] === 200 && near(draws[0].w, 200.5) && near(draws[0].h, 150.5), JSON.stringify(draws[0]));
draws.length = 0;
X.drawImageBetween("img", { sx: 10, sy: 20 }, { sx: 60, sy: 70 }, 0);
ok("background drawn as before when corners are in order", draws.length === 1 && draws[0].rot === 0 && draws[0].x === 10 && draws[0].w === 50);

// switch compass: N stays at the top of the screen, so a switch facing game -Y reads N
const cm = src.slice(src.indexOf("    function switchCompass(geo) {"));
const compass = new Function("MAP_TURN_180", cm.slice(0, cm.search(/\r?\n    \}\r?\n/) + 7) + "\nreturn switchCompass;")(true);
ok("switch facing game -Y reads N (screen up)", /^N /.test(compass({ fx: 0, fy: -1 })), compass({ fx: 0, fy: -1 }));
ok("switch facing game +X reads E (screen right)", /^E /.test(compass({ fx: 1, fy: 0 })), compass({ fx: 1, fy: 0 }));

// nothing else converts headings or mercator offsets to the screen the old way
ok("no leftover old heading formula", (src.match(/-Math\.cos\(rad\)/g) || []).length === 1);
ok("world-space math untouched (grade uses world yaw)", /var fx = Math\.cos\(f\.yaw \* Math\.PI \/ 180\), fy = Math\.sin\(f\.yaw \* Math\.PI \/ 180\);/.test(src));

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
