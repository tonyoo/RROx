// XZX-32: the coupling-chain walkers must follow a 150-car train end to end (they stopped at 120).
const fs = require("fs");
const src = fs.readFileSync(process.argv[2] || require("path").join(__dirname, "..", "..", "RRMap", "public", "map.js"), "utf8");
const a = src.indexOf("    // XZX-32: longest chain walked from one car");
const b = src.indexOf("    function isLocoEnd(f)");
const c = src.indexOf("    function walkConsist(start, firstId, byId, seen) {");
const d = src.indexOf("    function consistOf(item)");
const code = (a > 0 ? src.slice(a, b) : src.slice(src.indexOf("    function otherEnd"), b)) + src.slice(c, d) +
  "\nmodule.exports = { walkFrom, walkConsist };";
const m = { exports: {} };
new Function("module", code)(m);
const cars = [], byId = {};
for (let i = 0; i < 150; i++) { const f = { id: "c" + i, coupled_front: i > 0 ? "c" + (i - 1) : null, coupled_rear: i < 149 ? "c" + (i + 1) : null }; cars.push(f); byId[f.id] = f; }
const w = m.exports.walkFrom(cars[0], "c1", byId);
const k = m.exports.walkConsist(cars[0], "c1", byId, {});
const ok = w.length === 149 && k.cars.length === 149 && k.end === "open";
console.log((ok ? "PASS" : "FAIL") + " walk 150-car chain: walkFrom=" + w.length + " walkConsist=" + k.cars.length + " end=" + k.end);
process.exit(ok ? 0 : 1);
