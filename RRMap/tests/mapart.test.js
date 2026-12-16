// XZX-52 map art (release/mapart.js): node --test RRMap/tests/mapart.test.js
// A small v11 pak built here (AES-encrypted index with a test key), the encoded-entry decoder, DXT1/DXT5 decoding
// and the 180-degree turn, the OrthographicWidth reader, the tile grid of makeTiles(), the stamp check, and the
// generic map keys in projection.js. Never reads the game; no game asset is used.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const A = require("../../release/mapart.js");
const P = require("../public/projection.js");

const KEY = Buffer.from("00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff", "hex");

function fstring(s) {
    const b = Buffer.alloc(4 + s.length + 1);
    b.writeInt32LE(s.length + 1, 0);
    b.write(s, 4, "latin1");
    return b;
}
function i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; }
function u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; }
function pad16(b) { const n = (16 - (b.length % 16)) % 16; return Buffer.concat([b, Buffer.alloc(n)]); }
function enc(b, key) { const c = crypto.createCipheriv("aes-256-ecb", key, null); c.setAutoPadding(false); return Buffer.concat([c.update(pad16(b)), c.final()]); }

// files: { "arr/Content/a/b.uexp": Buffer }. Returns the pak bytes (v11, encrypted index, plain entries).
function makePak(files, key) {
    const parts = [];
    let pos = 0;
    const entries = [];
    for (const name of Object.keys(files)) {
        const data = files[name];
        const hdr = Buffer.alloc(53);
        hdr.writeBigUInt64LE(0n, 0); hdr.writeBigUInt64LE(BigInt(data.length), 8); hdr.writeBigUInt64LE(BigInt(data.length), 16);
        entries.push({ name: name, offset: pos, usize: data.length });
        parts.push(hdr, data);
        pos += 53 + data.length;
    }
    const encoded = [];
    let eoff = 0;
    for (const e of entries) {
        const flags = (1 << 31) | (1 << 30); // 32-bit offset and size, no compression, not encrypted
        const b = Buffer.concat([u32(flags), u32(e.offset), u32(e.usize)]);
        e.eo = eoff; eoff += b.length; encoded.push(b);
    }
    const encodedBuf = Buffer.concat(encoded);
    // full directory index: grouped by directory
    const dirs = {};
    for (const e of entries) {
        const i = e.name.lastIndexOf("/");
        const d = "/" + e.name.slice(0, i + 1), f = e.name.slice(i + 1);
        (dirs[d] = dirs[d] || []).push([f, e.eo]);
    }
    const fdParts = [i32(Object.keys(dirs).length)];
    for (const d of Object.keys(dirs)) {
        fdParts.push(fstring(d.replace(/^\//, "")), i32(dirs[d].length));
        for (const [f, eo] of dirs[d]) fdParts.push(fstring(f), i32(eo));
    }
    const fd = enc(Buffer.concat(fdParts), key);
    const fdOff = pos;
    parts.push(fd); pos += fd.length;
    const index = enc(Buffer.concat([
        fstring("../../../"), i32(entries.length), u64(1234), i32(0), i32(1), u64(fdOff), u64(fd.length), Buffer.alloc(20),
        i32(encodedBuf.length), encodedBuf, i32(0),
    ]), key);
    const indexOff = pos;
    parts.push(index); pos += index.length;
    const footer = Buffer.alloc(221);
    footer[16] = 1; footer.writeUInt32LE(0x5A6F12E1, 17); footer.writeUInt32LE(11, 21);
    footer.writeBigUInt64LE(BigInt(indexOff), 25); footer.writeBigUInt64LE(BigInt(index.length), 33);
    parts.push(footer);
    return Buffer.concat(parts);
}

// A fake cooked Texture2D .uexp around raw block data, laid out like the game's (size, PF_ string, 12 bytes, mip 0).
function fakeTexture(w, h, fmt, blocks) {
    return Buffer.concat([Buffer.alloc(20, 7), i32(w), i32(h), u32(0), fstring(fmt), Buffer.alloc(12), blocks, Buffer.alloc(16)]);
}
function rgb565(r, g, b) { return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3); }
// One DXT1 block: c0, c1, all 16 texels index idx.
function dxt1Block(c0, c1, idx) {
    const b = Buffer.alloc(8);
    b.writeUInt16LE(c0, 0); b.writeUInt16LE(c1, 2);
    let bits = 0; for (let j = 0; j < 16; j++) bits |= (idx[j] & 3) << (2 * j);
    b.writeUInt32LE(bits >>> 0, 4);
    return b;
}

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), "mapart-")); }

test("pak: encrypted v11 index is listed, entries read back, filter applies", () => {
    const d = tmpdir();
    const tex = fakeTexture(4, 4, "PF_DXT1", dxt1Block(0xffff, 0, new Array(16).fill(0)));
    const files = {
        "arr/Content/UI/map/minimap/minimapFirstData/LargeMaps/TestMap/MaxiMap_Image_TestMap.uexp": tex,
        "arr/Content/UI/map/minimap/minimapFirstData/Blueprint/DA_MM_TestMap.uexp": Buffer.from("hello"),
        "arr/Content/Other/thing.uasset": Buffer.from("not wanted"),
    };
    const file = path.join(d, "pakchunk0-Windows.pak");
    fs.writeFileSync(file, makePak(files, KEY));
    const pak = A.extractPak(file, { key: KEY });
    try {
        assert.strictEqual(pak.version, 11);
        assert.strictEqual(pak.mount, "../../../");
        assert.strictEqual(pak.entries.length, 3);
        const names = pak.entries.map((e) => e.name).sort();
        assert.ok(names.includes("../../../arr/Content/Other/thing.uasset"));
        const da = pak.entries.find((e) => /DA_MM_TestMap/.test(e.name));
        assert.strictEqual(pak.read(da).toString(), "hello");
        const mx = pak.entries.find((e) => /MaxiMap/.test(e.name));
        assert.deepStrictEqual(pak.read(mx), tex);
    } finally { pak.close(); }
    const only = A.extractPak(file, { key: KEY, filter: (n) => /\.uexp$/.test(n) });
    assert.strictEqual(only.entries.length, 2);
    only.close();
    assert.throws(() => A.extractPak(file, { key: Buffer.alloc(32, 9) }), /wrong AES key|decrypt|range|offset/i);
    fs.writeFileSync(path.join(d, "junk.pak"), Buffer.alloc(500));
    assert.throws(() => A.extractPak(path.join(d, "junk.pak"), { key: KEY }), /no pak footer/);
});

test("pak: encoded entry with 64-bit offset/size and a compression method", () => {
    const b = Buffer.concat([u32((3 << 23) | (1 << 22)), u64(5000000000), u64(77)]);
    const e = A.decodeEntry(b, 0);
    assert.deepStrictEqual(e, { offset: 5000000000, usize: 77, compression: 3, encrypted: true });
    const b2 = Buffer.concat([u32((1 << 31) | (1 << 30) | 0x3f), u32(65536), u32(12), u32(34)]);
    assert.deepStrictEqual(A.decodeEntry(b2, 0), { offset: 12, usize: 34, compression: 0, encrypted: false });
});

test("scan + build on a mock game: one map, maps.json with half from DA_MM, the old tile grid, then current", () => {
    const d = tmpdir();
    const game = path.join(d, "Railroads Online");
    fs.mkdirSync(path.join(game, "arr", "Content", "Paks"), { recursive: true });
    // 8x8 DXT1: four 4x4 blocks red, green, blue, white (left to right, top to bottom)
    const red = rgb565(255, 0, 0), green = rgb565(0, 255, 0), blue = rgb565(0, 0, 255), white = 0xffff;
    const z = new Array(16).fill(0);
    const tex = fakeTexture(8, 8, "PF_DXT1", Buffer.concat([dxt1Block(red, 0, z), dxt1Block(green, 0, z), dxt1Block(blue, 0, z), dxt1Block(white, 0, z)]));
    const da = Buffer.concat([Buffer.alloc(14, 0), Buffer.alloc(8), Buffer.alloc(8)]);
    da.writeDoubleLE(612100, 14); da.writeDoubleLE(300, 22);
    const base = "arr/Content/UI/map/minimap/minimapFirstData/";
    fs.writeFileSync(path.join(game, "arr", "Content", "Paks", "pakchunk0-Windows.pak"), makePak({
        [base + "LargeMaps/Test_Map1/MaxiMap_Image_Test_Map1.uexp"]: tex,
        [base + "LargeMaps/Test_Map1/MaxiMap_Image_Test_Map1_AdjustedColors.uexp"]: tex,
        [base + "LargeMaps/Test_Map1/HeightMap_Image_Test_Map1.uexp"]: tex,
        [base + "LargeMaps/../../evil/MaxiMap_x.uexp"]: tex,
        [base + "Blueprint/DA_MM_Test_Map1.uexp"]: da,
    }, KEY));
    const out = path.join(d, "app", "art", "game");
    assert.deepStrictEqual(A.artStatus(out, game), { ok: false, reason: "missing" });
    const st = A.build({ game: game, out: out, key: KEY, log: () => {} });
    assert.strictEqual(st.state, "done");
    const m = JSON.parse(fs.readFileSync(path.join(out, "maps.json"), "utf8"));
    assert.deepStrictEqual(Object.keys(m.maps), ["Test_Map1"]);
    assert.strictEqual(m.ext, "jpg");
    assert.strictEqual(m.tile, 512);
    assert.strictEqual(m.rotated, 180);
    const e = m.maps.Test_Map1;
    assert.strictEqual(e.half, 306050);
    assert.strictEqual(e.width_from, "DA_MM_Test_Map1");
    assert.strictEqual(e.kinds.maxi, "MaxiMap_Image_Test_Map1_AdjustedColors");
    assert.strictEqual(e.kinds.height, "HeightMap_Image_Test_Map1");
    assert.strictEqual(e.kinds.mini, undefined);
    assert.deepStrictEqual(e.levels.map((l) => l.size), [8, 4, 2, 1]);
    assert.strictEqual(e.levels[0].cm_per_px, 2 * 306050 / 8);
    for (let l = 0; l < 4; l++) assert.ok(fs.existsSync(path.join(out, "Test_Map1", "maxi", String(l), "0_0.jpg")));
    const jpg = fs.readFileSync(path.join(out, "Test_Map1", "maxi", "0", "0_0.jpg"));
    assert.strictEqual(jpg[0], 0xff); assert.strictEqual(jpg[1], 0xd8);
    assert.ok(!fs.existsSync(out + ".tmp"));
    assert.deepStrictEqual(A.artStatus(out, game), { ok: true, reason: "current" });
    assert.strictEqual(A.readBuildStatus(out).state, "done");
    // a game update (pak size changes) makes it stale
    fs.appendFileSync(path.join(game, "arr", "Content", "Paks", "pakchunk0-Windows.pak"), "x");
    assert.strictEqual(A.artStatus(out, game).ok, false);
});

test("build fails cleanly without a game and leaves no partial output", () => {
    const d = tmpdir();
    const out = path.join(d, "art", "game");
    assert.throws(() => A.build({ game: null, out: out, log: () => {} }), /not found/);
    assert.strictEqual(A.readBuildStatus(out).state, "failed");
    assert.ok(!fs.existsSync(out));
});

test("DXT1 and DXT5 decode, turned 180 degrees", () => {
    const red = rgb565(255, 0, 0), blue = rgb565(0, 0, 255);
    const idx = new Array(16).fill(0); idx[0] = 1; idx[1] = 2; idx[2] = 3;
    const t1 = A.decodeTexture(fakeTexture(4, 4, "PF_DXT1", dxt1Block(red, blue, idx)), { rotate180: false });
    const px = (img, x, y) => Array.from(img.rgb.subarray((y * img.w + x) * 3, (y * img.w + x) * 3 + 3));
    assert.deepStrictEqual(px(t1, 0, 1), [255, 0, 0]);
    assert.deepStrictEqual(px(t1, 0, 0), [0, 0, 255]);
    assert.deepStrictEqual(px(t1, 1, 0), [170, 0, 85]);   // (2*c0 + c1) / 3
    assert.deepStrictEqual(px(t1, 2, 0), [85, 0, 170]);
    // c0 <= c1: three colours + black
    const t3 = A.decodeTexture(fakeTexture(4, 4, "PF_DXT1", dxt1Block(blue, red, idx)), { rotate180: false });
    assert.deepStrictEqual(px(t3, 0, 0), [255, 0, 0]);
    assert.deepStrictEqual(px(t3, 1, 0), [127, 0, 127]);
    assert.deepStrictEqual(px(t3, 2, 0), [0, 0, 0]);
    assert.deepStrictEqual(px(t3, 0, 1), [0, 0, 255]);
    // DXT5: 8 alpha bytes ignored, colour block always 4-colour
    const d5 = Buffer.concat([Buffer.alloc(8, 0xab), dxt1Block(blue, red, idx)]);
    const t5 = A.decodeTexture(fakeTexture(4, 4, "PF_DXT5", d5), { rotate180: false });
    assert.deepStrictEqual(px(t5, 1, 0), [85, 0, 170]);
    // rotated: texel (x, y) lands at (w-1-x, h-1-y)
    const r = A.decodeTexture(fakeTexture(4, 4, "PF_DXT1", dxt1Block(red, blue, idx)));
    assert.deepStrictEqual(px(r, 3, 3), [0, 0, 255]);
    assert.deepStrictEqual(px(r, 2, 3), [170, 0, 85]);
    assert.throws(() => A.decodeTexture(fakeTexture(4, 4, "PF_B8G8R8A8", Buffer.alloc(64))), /unsupported/);
});

test("OrthographicWidth: first whole-centimetre double between 0.5 km and 50 km", () => {
    const b = Buffer.alloc(40);
    b.writeDoubleLE(123.5, 2); b.writeDoubleLE(408100, 14); b.writeDoubleLE(612100, 26);
    assert.strictEqual(A.readOrthoWidth(b), 408100);
    assert.strictEqual(A.readOrthoWidth(Buffer.alloc(40)), null);
});

test("makeTiles: the 512 px grid at 4 levels, edge tiles cut, uniform colour survives resampling", () => {
    const d = tmpdir();
    const size = 1100;
    const rgb = Buffer.alloc(size * size * 3);
    for (let i = 0; i < rgb.length; i += 3) { rgb[i] = 40; rgb[i + 1] = 120; rgb[i + 2] = 200; }
    const r = A.makeTiles({ w: size, h: size, rgb: rgb }, d, { quality: 90 });
    assert.deepStrictEqual(A.levelSizes(size), [1100, 550, 275, 138]);
    assert.strictEqual(r.tiles, 9 + 4 + 1 + 1);
    assert.ok(fs.existsSync(path.join(d, "0", "2_2.jpg")) && !fs.existsSync(path.join(d, "0", "3_0.jpg")));
    assert.ok(fs.existsSync(path.join(d, "1", "1_1.jpg")));
    const small = A.resize(rgb, size, size, 275, 275);
    assert.strictEqual(small.length, 275 * 275 * 3);
    for (let i = 0; i < small.length; i += 3 * 997) assert.deepStrictEqual([small[i], small[i + 1], small[i + 2]], [40, 120, 200]);
    assert.deepStrictEqual(A.levelSizes(6144), [6144, 3072, 1536, 768]);
    assert.deepStrictEqual(A.levelInfo(306050, 6144).map((l) => [l.tiles, l.cm_per_px]), [[12, 99.62565104166667], [6, 199.25130208333334], [3, 398.5026041666667], [2, 797.0052083333334]]);
});

test("projection.gameMap: any plain map key from maps.json, longest match, unsafe keys ignored", () => {
    assert.strictEqual(P.gameMap("/Game/Maps/AuroraFalls/AuroraFalls"), "AuroraFalls");
    assert.strictEqual(P.gameMap("Mesa Plains"), "MesaPlains");
    assert.strictEqual(P.gameMap("NewMap2"), null);
    assert.strictEqual(P.gameMap("/Game/Maps/NewMap2/NewMap2", ["AuroraFalls", "NewMap2", "NewMap"]), "NewMap2");
    assert.strictEqual(P.gameMap("evil", ["../evil", "ev il"]), null);
    assert.strictEqual(P.gameMap("PineValley", []), "PineValley");
});

test("server serves any map key, jpg/webp/png only, and nothing outside art/game", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
    const m = /urlPath\.match\((\/\^\\\/game.*?\$\/)\)/.exec(src);
    assert.ok(m, "gameArtFile pattern found");
    const re = eval(m[1]);
    assert.ok(re.test("/game/AuroraFalls/maxi/0/11_3.jpg"));
    assert.ok(re.test("/game/New_Map2/height/3/1_1.webp"));
    assert.ok(!re.test("/game/../maxi/0/1_1.jpg"));
    assert.ok(!re.test("/game/%2e%2e/maxi/0/1_1.jpg"));
    assert.ok(!re.test("/game/AuroraFalls/maxi/0/1_1.exe"));
    assert.ok(!re.test("/game/AuroraFalls/other/0/1_1.jpg"));
    assert.ok(!re.test("/game/1Map/maxi/0/1_1.jpg"));
});
