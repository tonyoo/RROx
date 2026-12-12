// XZX-34 tests for the Industries / Cargo board. No dependencies: node RRMap/tests/industries_board.test.js
// Section 4 (DOM) runs only when jsdom can be required (NODE_PATH or a local install); otherwise it is skipped.
"use strict";
const fs = require("fs");
const path = require("path");
const B = require("../public/industries-ui.js");

let fails = 0, passes = 0;
function check(name, ok, extra) {
    if (ok) passes++; else fails++;
    console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + extra : ""));
}
function eq(name, got, want) { check(name, JSON.stringify(got) === JSON.stringify(want), "got " + JSON.stringify(got) + " want " + JSON.stringify(want)); }
const clone = (o) => JSON.parse(JSON.stringify(o));
const sample = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "world_sample.json"), "utf8"));

// ---- 1. industries from a real world.json (Lake Valley sample) ------------------------------------
{
    const m = B.industryModel(sample);
    const withStores = sample.industries.filter((i) => (i.storages || []).length).length;
    eq("industry rows = industries that report storage", m.length, withStores);
    check("telegraph offices and engine sheds (no storage) are left out", !m.some((e) => /telegraph|enginehouse|engineshed/i.test(e.name) && !/foundation/i.test(e.name)));
    const by = (n) => m.find((e) => e.name === n);
    const wf = by("Wheat Farm") || by("WheatFarm");
    check("WheatFarm found", !!wf, m.map((e) => e.name).join(","));
    const seed = wf.inputs.find((l) => l.cargo === "SeedPallet");
    eq("WheatFarm SeedPallet 96/100", [seed.amount, seed.max, Math.round(seed.frac * 100), seed.level], [96, 100, 96, "full"]);
    const water = wf.inputs.find((l) => l.cargo === "DrinkingWater");
    eq("WheatFarm DrinkingWater 68/100 ok", [water.amount, water.max, water.level], [68, 100, "ok"]);
    const grain = wf.outputs.find((l) => l.cargo === "Grain");
    eq("WheatFarm Grain 40/40 full", [grain.amount, grain.max, grain.level], [40, 40, "full"]);
    check("WheatFarm: inputs 2, outputs 2", wf.inputs.length === 2 && wf.outputs.length === 2);
    const cf = by("CattleFarm") || by("Cattle Farm");
    const cattle = cf.outputs.filter((l) => l.cargo === "Cattle");
    eq("CattleFarm: the two Cattle stores are one line, 0/40", [cattle.length, cattle[0].amount, cattle[0].max, cattle[0].stores], [1, 0, 40, 2]);
    const sm = by("StampMill") || by("Stamp Mill");
    eq("StampMill needs 4 inputs, nothing ready", [sm.needs.length, sm.ready.length], [4, 0]);
    const ra = by("RailExpressAgency") || by("Rail Express Agency");
    check("unlimited input never needs anything", ra.inputs[0].unlimited === true && ra.needs.length === 0 && ra.inputs[0].frac === null);
    const wr = m.filter((e) => /woodrick/i.test(e.name));
    check("Woodrick FireWood adds up (100+97 / 200)", wr.some((e) => e.outputs[0].amount === 197 && e.outputs[0].max === 200) && wr.every((e) => e.outputs.length === 1), JSON.stringify(wr.map((e) => e.outputs)));
    const ioe = by("IronOreMine") || by("Iron Ore Mine");
    eq("IronOreMine output IronOre 281/290 full (97%)", [ioe.outputs[0].cargo, ioe.outputs[0].amount, ioe.outputs[0].max, ioe.outputs[0].level], ["IronOre", 281, 290, "full"]);
    eq("IronOreMine Beam 18/30 input is ok (60%)", ioe.inputs.find((l) => l.cargo === "Beam").level, "ok");
    const cm = by("Coalmine") || by("Coal mine") || by("Coalmine");
    eq("Coalmine Rail 30/60 input", cm.inputs.find((l) => l.cargo === "Rail").frac, 0.5);
    const ndx = (f, q) => m.filter((e) => B.industryMatches(e, f, q || "")).length;
    check("filter needs < all", ndx("needs") > 0 && ndx("needs") < ndx("all"));
    check("filter ready > 0", ndx("ready") > 0);
    check("filter full includes WheatFarm", m.filter((e) => B.industryMatches(e, "full", "")).some((e) => e === wf));
    eq("search by cargo 'seed' finds WheatFarm and the freight depot", m.filter((e) => B.industryMatches(e, "all", "seed")).map((e) => e.name).sort(), m.filter((e) => e.inputs.concat(e.outputs).some((l) => /seed/i.test(l.label))).map((e) => e.name).sort());
    check("every row has an id and a name", m.every((e) => e.id && e.name));
    const sig = JSON.stringify(m);
    check("model is deterministic", sig === JSON.stringify(B.industryModel(clone(sample))));
}

// ---- 2. facilities that are not an industry ------------------------------------------------------
{
    const w = { industries: [{ id: "i1", name: "Sawmill", x: 0, y: 0, storages: [{ role: "educt", type: "Log", amount: 10, max: 100 }] }],
        facilities: [
            { id: "i1", name: "twin", x: 5, y: 5, stores: [{ type: "Log", amount: 1, max: 1 }] },
            { id: "f2", name: "WaterTank", x: 90000, y: 0, stores: [{ type: "Water", amount: 100, max: 400 }] },
            { id: "f3", name: "NearSawmill", x: 100, y: 100, stores: [{ type: "Sand", amount: 1, max: 1 }] },
            { id: "f4", name: "Empty", x: 5000, y: 5000, stores: [] }] };
    const m = B.industryModel(w);
    eq("facility rows: only the one not already an industry and with stores", m.map((e) => e.id + ":" + e.kind), ["i1:industry", "f2:facility"]);
    eq("facility stores count as output", m[1].outputs[0].label, "Water");
}

// ---- 3. cargo ----------------------------------------------------------------------------------
function car(id, o) {
    return Object.assign({ id, name: "Car " + id, number: id, type: "flatcar_cordwood", loco: false, is_tender: false, x: 0, y: 0, speed: 0, freight_type: "None", freight_amount: 0, freight_max: 10, freight_mass_kg: 0, mass_kg: 8000, coupled_front: null, coupled_rear: null }, o || {});
}
{
    const m = B.cargoModel(sample);
    eq("sample: 6 loaded cars, all Rail", [m.totals.loadedCars, m.cargos.length, m.cargos[0].cargo], [6, 1, "Rail"]);
    const r = m.cargos[0];
    eq("sample: Rail 6 cars, 60 units, 27,000 kg", [r.cars, r.amount, r.kg], [6, 60, 27000]);
    eq("sample: all Rail cars are stopped", [r.stopped.cars, r.moving.cars], [6, 0]);
    eq("sample: 27,000 kg is 59,525 lb", B.fmtLb(r.kg), "59,525 lb");
    check("sample: stopped spots add up to 6 cars", r.stopped.spots.reduce((a, s) => a + s.cars, 0) === 6);
    check("sample: counts empty freight cars and not coaches or tenders", m.totals.emptyCars === sample.frames.filter((f) => !f.loco && !f.is_tender && f.freight_type === "None").length);
}
{
    const w = {
        industries: [
            { id: "saw", name: "Sawmill", x: 0, y: 0, storages: [{ role: "educt", type: "Log", amount: 1, max: 9 }] },
            { id: "mine", name: "Coalmine", x: 500000, y: 0, storages: [{ role: "product", type: "Coal", amount: 1, max: 9 }] }],
        facilities: [],
        frames: [
            // train A: loco + 3 lumber cars, moving
            { id: "L1", name: "Class 100<br>", number: "100", type: "Class100", loco: true, is_tender: false, x: 900000, y: 900000, speed: 5, coupled_front: null, coupled_rear: "A1" },
            car("A1", { freight_type: "Lumber", freight_amount: 10, freight_mass_kg: 4000, speed: 5, x: 900000, y: 900000, coupled_front: "L1", coupled_rear: "A2" }),
            car("A2", { freight_type: "Lumber", freight_amount: 10, freight_mass_kg: 4000, speed: 5, coupled_front: "A1", coupled_rear: "A3" }),
            car("A3", { freight_type: "Lumber", freight_amount: 5, freight_mass_kg: 2000, speed: 5, coupled_front: "A2" }),
            // two lumber cars sitting 40 m from the sawmill
            car("S1", { freight_type: "Lumber", freight_amount: 10, freight_mass_kg: 4000, x: 4000, y: 0 }),
            car("S2", { freight_type: "Lumber", freight_amount: 10, freight_mass_kg: 4000, x: 4400, y: 0 }),
            // coal: one at the mine, one loose in the middle of nowhere (>150 m from anything)
            car("C1", { freight_type: "Coal", freight_amount: 20, freight_mass_kg: 20000, x: 500000, y: 9000, type: "drgw_gondola_33ft" }),
            car("C2", { freight_type: "Coal", freight_amount: 20, freight_mass_kg: 20000, x: 250000, y: 250000, type: "drgw_gondola_33ft" }),
            // a car with cargo amount but unknown mass
            car("U1", { freight_type: "Grain", freight_amount: 3, freight_mass_kg: null, x: 1e6, y: 1e6 }),
            // empties and non-freight
            car("E1", { speed: 4 }), car("E2"),
            car("K1", { type: "Coach_DSPRR_1", freight_type: null, freight_amount: null, freight_max: null, freight_mass_kg: null }),
            { id: "T1", type: "Class100_Tender", loco: false, is_tender: true, freight_type: "Coal", freight_amount: 99, speed: 0 }
        ]
    };
    const m = B.cargoModel(w);
    eq("mock: loaded car count", m.totals.loadedCars, 8);
    eq("mock: cargos sorted by cars (Lumber 5, Coal 2, Grain 1)", m.cargos.map((c) => c.cargo + c.cars), ["Lumber5", "Coal2", "Grain1"]);
    const lum = m.cargos[0];
    eq("Lumber: 5 cars, 45 units", [lum.cars, lum.amount], [5, 45]);
    eq("Lumber lb: 18,000 kg = 39,683 lb", B.fmtLb(lum.kg), "39,683 lb");
    eq("Lumber: 3 moving / 2 stopped", [lum.moving.cars, lum.stopped.cars], [3, 2]);
    eq("Lumber moving: one train, titled after its loco, jump to the loco", [lum.moving.trains.length, lum.moving.trains[0].cars, lum.moving.trains[0].jumpId, lum.moving.trains[0].jumpKind, /Class 100/.test(lum.moving.trains[0].title)], [1, 3, "L1", "engine", true]);
    eq("Lumber moving kg", lum.moving.kg, 10000);
    eq("Lumber stopped: both cars grouped at the Sawmill", [lum.stopped.spots.length, lum.stopped.spots[0].industryId, lum.stopped.spots[0].cars, lum.stopped.spots[0].title, lum.stopped.spots[0].jumpId], [1, "saw", 2, "At Sawmill", "S1"]);
    const coal = m.cargos[1];
    eq("Coal: at the Coalmine and one loose", coal.stopped.spots.map((s) => String(s.industryId)).sort(), ["mine", "null"]);
    check("Coal loose spot says no industry nearby", coal.stopped.spots.some((s) => /no industry nearby/.test(s.title)));
    check("tender cargo is ignored", m.totals.loadedCars === 8 && !m.cargos.some((c) => c.cargo === "Coal" && c.amount >= 99));
    const gr = m.cargos[2];
    eq("Grain with unknown mass: counted, no weight", [gr.cars, gr.amount, gr.kgKnown], [1, 3, 0]);
    eq("empties: 2 freight cars (1 moving), coach not counted", [m.totals.emptyCars, m.totals.empty.moving, m.totals.empty.stopped], [2, 1, 1]);
    eq("totals stopped + moving = loaded", m.totals.stopped + m.totals.moving, 8);
    check("search finds by place", B.cargoMatches(lum, "sawmill") && !B.cargoMatches(coal, "sawmill"));
    eq("speed threshold 0.2 m/s", [B.isMoving({ speed: 0.19 }), B.isMoving({ speed: -0.3 }), B.isMoving({ speed: null })], [false, true, false]);
    eq("isLoaded", [B.isLoaded(car("x", { freight_type: "Coal", freight_amount: 1 })), B.isLoaded(car("x")), B.isLoaded(car("x", { freight_type: null })), B.isLoaded({ loco: true, freight_type: "Coal", freight_amount: 5 })], [true, false, false, false]);
}
{
    const l = B.storageLines([{ role: "educt", type: "Coal", amount: 0, max: 100 }, { role: "educt", type: "Beam", amount: 24, max: 100 }, { role: "product", type: "Lumber", amount: 95, max: 100 }, { role: "product", type: "Sand", amount: 5, max: 0 }, { type: "Water", amount: 3, max: 10 }], {}, { labelOf: String, freightLabel: String, storageCargo: (s) => s.type });
    eq("levels: empty / low / full / no capacity / unknown role", l.map((x) => x.level), ["empty", "low", "full", "ok", "ok"]);
    eq("roles", l.map((x) => x.role), ["in", "in", "out", "out", "stored"]);
    eq("no capacity -> no bar fraction", l[3].frac, null);
}
{
    check("no world / empty world is safe", B.industryModel(null).length === 0 && B.cargoModel({}).cargos.length === 0 && B.cargoModel(null).totals.loadedCars === 0);
    check("pounds only: module has no tonne text", !/tonne|metric/i.test(fs.readFileSync(path.join(__dirname, "..", "public", "industries-ui.js"), "utf8")));
    const big = { frames: [], industries: [] };
    for (let i = 0; i < 2000; i++) big.frames.push(car("b" + i, { freight_type: "Coal", freight_amount: 1, freight_mass_kg: 1, coupled_front: i ? "b" + (i - 1) : null, coupled_rear: i < 1999 ? "b" + (i + 1) : null }));
    const t0 = Date.now();
    const bm = B.cargoModel(big);
    check("2000 coupled cars model in well under a second", Date.now() - t0 < 500 && bm.totals.loadedCars === 2000, Date.now() - t0);
}

// ---- 4. DOM (jsdom, optional) -------------------------------------------------------------------
let JSDOM = null;
try { JSDOM = require("jsdom").JSDOM; } catch (e) {}
if (!JSDOM) {
    console.log("SKIP DOM tests (jsdom not installed)");
} else {
    const html = '<body><header id="bar"><span class="spacer"></span><button id="lists-open"></button><button id="settings-open"></button></header>' +
        '<aside id="lists" hidden><button id="lists-close"></button></aside><aside id="settings" hidden><button id="settings-close"></button></aside></body>';
    const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://127.0.0.1:4732/" });
    const win = dom.window;
    const doc = win.document;
    global.document = doc;
    let world = clone(sample);
    const flights = [];
    win.RailLink = {
        board: {
            world: () => world,
            frameById: (id) => (world.frames || []).find((f) => f.id === id) || null,
            flyTo: (kind, item) => flights.push([kind, item.id]),
            labelOf: (v) => String(v == null ? "" : v).replace(/<br\s*\/?>/gi, " ").trim(),
            freightLabel: (n) => ({ Rail: "Rails", SeedPallet: "Seed pallets" }[n] || n),
            storageCargo: (s) => (s.holds && s.holds[0]) || s.type || "",
            frameTitle: (f) => f.name
        }
    };
    B.boot(win);
    const open = doc.getElementById("board-open");
    check("button added after Lists", !!open && doc.getElementById("lists-open").nextSibling === open);
    const panel = doc.getElementById("board");
    check("panel starts hidden", panel.hidden === true);
    open.click();
    const body = doc.getElementById("board-body");
    check("open shows industry cards", !panel.hidden && body.querySelectorAll(".board-card").length === B.industryModel(sample).length);
    check("button state pressed", open.getAttribute("aria-pressed") === "true");
    const jumpBtns = body.querySelectorAll(".board-card-head > button");
    jumpBtns[0].click();
    eq("Jump on the first industry calls flyTo(industry, id)", flights[0], ["industry", B.industryModel(sample)[0].id]);
    // live update keeps scroll, search text and filter
    const search = doc.getElementById("board-search");
    search.value = "lumber";
    search.dispatchEvent(new win.Event("input"));
    const chip = Array.from(doc.querySelectorAll(".board-chips button")).find((b) => b.textContent === "Has output");
    chip.click();
    const nowCards = body.querySelectorAll(".board-card").length;
    check("search + filter narrow the list", nowCards > 0 && nowCards < B.industryModel(sample).length, nowCards);
    body.scrollTop = 37;
    world = clone(world);
    world.seq += 1;
    world.industries.forEach((i) => { if (/sawmill/i.test(i.name)) i.storages.forEach((s) => { if (s.role === "product") s.amount = Math.max(0, s.amount - 5); }); });
    let waited = 0;
    return new Promise((resolve) => {
        function poll() {
            const txt = body.textContent;
            if (/95 \/ 100|95\/100/.test(txt) || waited > 2500) return resolve();
            waited += 100; setTimeout(poll, 100);
        }
        poll();
    }).then(() => {
        check("snapshot change re-rendered the numbers", /95 \/ 100/.test(body.textContent), body.textContent.slice(0, 200));
        eq("scroll offset survived the update", body.scrollTop, 37);
        eq("search text survived the update", search.value, "lumber");
        check("filter chip survived the update", Array.from(doc.querySelectorAll(".board-chips button")).find((b) => b.textContent === "Has output").getAttribute("aria-pressed") === "true");
        // cargo tab
        Array.from(doc.querySelectorAll("#board .tabs button")).find((b) => b.textContent === "Cargo").click();
        search.value = ""; search.dispatchEvent(new win.Event("input"));
        check("cargo tab lists Rails with weight in lb", /Rails/.test(body.textContent) && /59,525 lb/.test(body.textContent) && !/tonne/i.test(body.textContent), body.textContent.slice(0, 300));
        const j = body.querySelector(".board-row button");
        j.click();
        check("cargo Jump calls flyTo for a car", flights.length === 2 && flights[1][0] === "car", JSON.stringify(flights));
        // opening Lists closes the board
        doc.getElementById("lists-open").click();
        check("opening Lists closes the board", panel.hidden === true);
        // shared view sessions: the board needs no command API
        check("board never uses fetch/POST", !/fetch\(|XMLHttpRequest|api\/command/.test(fs.readFileSync(path.join(__dirname, "..", "public", "industries-ui.js"), "utf8")));
        end();
    });
}
end();
function end() {
    if (end.done) return;
    end.done = true;
    console.log("\n" + passes + " passed, " + fails + " failed");
    process.exit(fails ? 1 : 0);
}
