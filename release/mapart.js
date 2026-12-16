// RailLink map art (XZX-52): builds the game map background tiles on the user's own PC from the user's own
// game files, so no game image is ever shipped. Pure Node (fs, zlib-free, crypto), no native addons, so it
// runs inside RailLink.exe (Node SEA). Port of RRMap/tools/mapart/{pakextract,decode_tex,make_tiles}.py.
//   extractPak()     reads a UE5 legacy .pak (v11: AES-256 encrypted index, plain uncompressed entries)
//   decodeTexture()  inline mip 0 of a cooked Texture2D .uexp (PF_DXT1 / PF_DXT5) to RGB, turned 180 degrees
//   makeTiles()      512 px JPEG tiles at 4 levels (source, 1/2, 1/4, 1/8; Lanczos-3), same grid as the old webp
//   build()          all of the above for every LargeMaps/<Map>, into <out> (written to <out>.tmp, then swapped)
// Only ever reads the game's pak files. CLI (source checkouts): node release/mapart.js <gameDir> <outDir>
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const encodeJpeg = require("./vendor/jpeg-encoder.js");

// The game's pak AES key (the same key RRMap/tools/mapart/pakextract.py uses; documented in HANDOFF.md).
// Override with env RAILLINK_PAK_KEY (64 hex digits) after a game update changes it.
const DEFAULT_KEY_HEX = "8440A60F42668617AFADC3C4EE2A2580CB61AF2FB4F634A36E3C8EF806DE32AB";
const FORMAT = 1;             // bump when the tile output changes; a different value forces a rebuild
const TILE = 512;
const LEVELS = 4;
const JPEG_QUALITY = 85;
// OrthographicWidth (cm) from DA_MM_<Map>, used when the data asset cannot be read.
const KNOWN_WIDTH = { AuroraFalls: 612100, MesaPlains: 612100, PineValley: 408100, LakeValley: 408100 };
const PAK_MAGIC = 0x5A6F12E1;
const FOOTER = 221;
const MAP_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function keyBuffer(hex) {
    const h = String(hex || process.env.RAILLINK_PAK_KEY || DEFAULT_KEY_HEX).replace(/^0x/i, "").trim();
    if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new Error("the pak key must be 64 hex digits");
    return Buffer.from(h, "hex");
}

function aesDecrypt(buf, key) {
    if (buf.length % 16) throw new Error("encrypted block is not a multiple of 16 bytes");
    const d = crypto.createDecipheriv("aes-256-ecb", key, null);
    d.setAutoPadding(false);
    return Buffer.concat([d.update(buf), d.final()]);
}

function readAt(fd, pos, size) {
    const b = Buffer.alloc(size);
    let got = 0;
    while (got < size) {
        const n = fs.readSync(fd, b, got, size - got, pos + got);
        if (n <= 0) throw new Error("unexpected end of file");
        got += n;
    }
    return b;
}

// FString at p: {s, p}
function fstr(b, p) {
    const n = b.readInt32LE(p); p += 4;
    if (n === 0) return { s: "", p: p };
    if (n < 0) { const s = b.toString("utf16le", p, p + 2 * (-n) - 2); return { s: s, p: p - 2 * n }; }
    const s = b.toString("latin1", p, p + n - 1);
    return { s: s, p: p + n };
}
function u64(b, p) { const v = b.readBigUInt64LE(p); if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("64-bit value too large"); return Number(v); }
function i64(b, p) { return Number(b.readBigInt64LE(p)); }

// Opens a pak and lists its files. filter(path) picks which names to keep (all when omitted).
// Returns { file, size, version, mount, entries: [{name, eo}], read(entry) -> Buffer, close() }.
function extractPak(file, opts) {
    opts = opts || {};
    const key = opts.key ? (Buffer.isBuffer(opts.key) ? opts.key : keyBuffer(opts.key)) : keyBuffer();
    const fd = fs.openSync(file, "r");
    try {
        const size = fs.fstatSync(fd).size;
        if (size < FOOTER) throw new Error("too small for a pak");
        const ft = readAt(fd, size - FOOTER, FOOTER);
        const encIndex = ft[16] !== 0;
        const magic = ft.readUInt32LE(17);
        const version = ft.readUInt32LE(21);
        if (magic !== PAK_MAGIC) throw new Error("no pak footer (magic " + magic.toString(16) + ")");
        if (version < 10) throw new Error("pak version " + version + " is not supported (need 10 or 11)");
        const indexOff = u64(ft, 25), indexSize = u64(ft, 33);
        if (indexOff + indexSize > size) throw new Error("index out of range");
        let ix = readAt(fd, indexOff, indexSize);
        if (encIndex) ix = aesDecrypt(ix, key);
        const mp = fstr(ix, 0);
        if (!/^(\.\.\/)*[A-Za-z0-9_./ -]*$/.test(mp.s) || mp.s.length > 260) throw new Error("index did not decrypt (wrong AES key?)");
        let p = mp.p;
        const count = ix.readInt32LE(p); p += 4;
        p += 8; // path hash seed
        if (ix.readInt32LE(p)) { p += 4 + 8 + 8 + 20; } else p += 4;
        const hasFull = ix.readInt32LE(p); p += 4;
        if (!hasFull) throw new Error("pak has no full directory index");
        const fdo = i64(ix, p), fds = i64(ix, p + 8); p += 16 + 20;
        const esz = ix.readInt32LE(p); p += 4;
        const encoded = ix.subarray(p, p + esz);
        let dir = readAt(fd, fdo, fds);
        if (encIndex) dir = aesDecrypt(dir, key);
        let q = 0;
        const nd = dir.readInt32LE(q); q += 4;
        const entries = [];
        for (let i = 0; i < nd; i++) {
            const d = fstr(dir, q); q = d.p;
            const nf = dir.readInt32LE(q); q += 4;
            for (let j = 0; j < nf; j++) {
                const nm = fstr(dir, q); q = nm.p;
                const eo = dir.readInt32LE(q); q += 4;
                const name = mp.s + d.s + nm.s;
                if (!opts.filter || opts.filter(name)) entries.push({ name: name, eo: eo });
            }
        }
        const out = {
            file: file, size: size, version: version, mount: mp.s, count: count, entries: entries,
            decode: function (eo) { return decodeEntry(encoded, eo); },
            read: function (entry) {
                if (entry.eo < 0) throw new Error(entry.name + ": not an encoded entry");
                const e = decodeEntry(encoded, entry.eo);
                if (e.compression || e.encrypted) throw new Error(entry.name + ": compressed or encrypted entries are not supported");
                // FPakEntry header in front of the data: offset, size, usize (3 x u64), compression u32, hash[20], flags u8, block size u32
                const hdr = readAt(fd, e.offset, 53);
                if (u64(hdr, 16) !== e.usize) throw new Error(entry.name + ": entry header does not match the index");
                return readAt(fd, e.offset + 53, e.usize);
            },
            close: function () { try { fs.closeSync(fd); } catch (err) {} },
        };
        return out;
    } catch (err) {
        try { fs.closeSync(fd); } catch (e2) {}
        throw err;
    }
}

// FPakEntry bit-encoded in the index (UE5 FPakFile::EncodePakEntry).
function decodeEntry(enc, eo) {
    let o = eo;
    const v = enc.readUInt32LE(o); o += 4;
    const compression = (v >>> 23) & 0x3f;
    const encrypted = (v & (1 << 22)) !== 0;
    if ((v & 0x3f) === 0x3f) o += 4;
    let offset, usize;
    if (v & (1 << 31)) { offset = enc.readUInt32LE(o); o += 4; } else { offset = u64(enc, o); o += 8; }
    if (v & (1 << 30)) { usize = enc.readUInt32LE(o); o += 4; } else { usize = u64(enc, o); o += 8; }
    return { offset: offset, usize: usize, compression: compression, encrypted: encrypted };
}

// ---- Texture2D (.uexp, inline mip 0) ----
function texInfo(b) {
    const i = b.indexOf("PF_", 0, "latin1");
    if (i < 16) throw new Error("no pixel format in texture");
    const n = b.readInt32LE(i - 4);
    const fmt = b.toString("latin1", i, i + n - 1);
    const w = b.readInt32LE(i - 16), h = b.readInt32LE(i - 12);
    const p = i + n + 12;
    let size;
    if (fmt === "PF_DXT1") size = w * h / 2;
    else if (fmt === "PF_DXT5") size = w * h;
    else throw new Error("unsupported texture format " + fmt);
    if (!(w > 0 && h > 0 && w % 4 === 0 && h % 4 === 0 && w <= 16384 && h <= 16384)) throw new Error("bad texture size " + w + "x" + h);
    if (p + size > b.length) throw new Error("texture data is short");
    return { fmt: fmt, w: w, h: h, offset: p, size: size };
}

// DXT1/DXT5 colour to RGB (alpha dropped, like Pillow's convert("RGB")). rotate180 writes pixel (x,y) at (w-1-x, h-1-y).
function decodeTexture(b, opts) {
    opts = opts || {};
    const t = texInfo(b);
    const w = t.w, h = t.h, rot = opts.rotate180 !== false;
    const out = Buffer.alloc(w * h * 3);
    const stride = t.fmt === "PF_DXT5" ? 16 : 8;
    const cOff = t.fmt === "PF_DXT5" ? 8 : 0;
    const four = t.fmt === "PF_DXT5";
    const pal = new Int32Array(12);
    let p = t.offset;
    const last = w * h - 1;
    for (let by = 0; by < h; by += 4) {
        for (let bx = 0; bx < w; bx += 4, p += stride) {
            const c0 = b[p + cOff] | (b[p + cOff + 1] << 8);
            const c1 = b[p + cOff + 2] | (b[p + cOff + 3] << 8);
            let r0 = (c0 >> 11) & 31, g0 = (c0 >> 5) & 63, b0 = c0 & 31;
            let r1 = (c1 >> 11) & 31, g1 = (c1 >> 5) & 63, b1 = c1 & 31;
            r0 = (r0 << 3) | (r0 >> 2); g0 = (g0 << 2) | (g0 >> 4); b0 = (b0 << 3) | (b0 >> 2);
            r1 = (r1 << 3) | (r1 >> 2); g1 = (g1 << 2) | (g1 >> 4); b1 = (b1 << 3) | (b1 >> 2);
            pal[0] = r0; pal[1] = g0; pal[2] = b0; pal[3] = r1; pal[4] = g1; pal[5] = b1;
            if (four || c0 > c1) {
                pal[6] = ((2 * r0 + r1) / 3) | 0; pal[7] = ((2 * g0 + g1) / 3) | 0; pal[8] = ((2 * b0 + b1) / 3) | 0;
                pal[9] = ((r0 + 2 * r1) / 3) | 0; pal[10] = ((g0 + 2 * g1) / 3) | 0; pal[11] = ((b0 + 2 * b1) / 3) | 0;
            } else {
                pal[6] = (r0 + r1) >> 1; pal[7] = (g0 + g1) >> 1; pal[8] = (b0 + b1) >> 1;
                pal[9] = 0; pal[10] = 0; pal[11] = 0;
            }
            const bits = (b[p + cOff + 4] | (b[p + cOff + 5] << 8) | (b[p + cOff + 6] << 16) | (b[p + cOff + 7] << 24)) >>> 0;
            for (let j = 0; j < 16; j++) {
                const idx = ((bits >>> (2 * j)) & 3) * 3;
                const x = bx + (j & 3), y = by + (j >> 2);
                let d = y * w + x;
                if (rot) d = last - d;
                d *= 3;
                out[d] = pal[idx]; out[d + 1] = pal[idx + 1]; out[d + 2] = pal[idx + 2];
            }
        }
    }
    return { w: w, h: h, fmt: t.fmt, rgb: out };
}

// ---- resampling (Lanczos-3, separable, like Pillow's Image.resize(LANCZOS)) ----
function lanczos(x) {
    if (x === 0) return 1;
    if (x <= -3 || x >= 3) return 0;
    const px = Math.PI * x;
    return 3 * Math.sin(px) * Math.sin(px / 3) / (px * px);
}
function coeffs(inSize, outSize) {
    const scale = inSize / outSize;
    const fs_ = Math.max(scale, 1);
    const support = 3 * fs_;
    const ksize = Math.ceil(support) * 2 + 1;
    const start = new Int32Array(outSize), count = new Int32Array(outSize);
    const k = new Float64Array(outSize * ksize);
    for (let i = 0; i < outSize; i++) {
        const center = (i + 0.5) * scale;
        let xmin = Math.max(Math.floor(center - support + 0.5), 0);
        let xmax = Math.min(Math.floor(center + support + 0.5), inSize);
        let sum = 0;
        const n = xmax - xmin;
        for (let x = 0; x < n; x++) { const wv = lanczos((x + xmin - center + 0.5) / fs_); k[i * ksize + x] = wv; sum += wv; }
        if (sum) for (let x = 0; x < n; x++) k[i * ksize + x] /= sum;
        start[i] = xmin; count[i] = n;
    }
    return { start: start, count: count, k: k, ksize: ksize };
}
function clamp8(v) { v = Math.round(v); return v < 0 ? 0 : v > 255 ? 255 : v; }
function resize(src, sw, sh, dw, dh) {
    // horizontal: sw x sh -> dw x sh
    const ch = coeffs(sw, dw);
    const tmp = Buffer.alloc(dw * sh * 3);
    for (let y = 0; y < sh; y++) {
        const row = y * sw * 3, orow = y * dw * 3;
        for (let x = 0; x < dw; x++) {
            const s = ch.start[x], n = ch.count[x], kb = x * ch.ksize;
            let r = 0, g = 0, b = 0, sp = row + s * 3;
            for (let t = 0; t < n; t++, sp += 3) { const wv = ch.k[kb + t]; r += src[sp] * wv; g += src[sp + 1] * wv; b += src[sp + 2] * wv; }
            const o = orow + x * 3;
            tmp[o] = clamp8(r); tmp[o + 1] = clamp8(g); tmp[o + 2] = clamp8(b);
        }
    }
    // vertical: dw x sh -> dw x dh
    const cv = coeffs(sh, dh);
    const out = Buffer.alloc(dw * dh * 3);
    const rowLen = dw * 3;
    const acc = new Float64Array(rowLen);
    for (let y = 0; y < dh; y++) {
        acc.fill(0);
        const s = cv.start[y], n = cv.count[y], kb = y * cv.ksize;
        for (let t = 0; t < n; t++) {
            const wv = cv.k[kb + t], sp = (s + t) * rowLen;
            for (let i = 0; i < rowLen; i++) acc[i] += tmp[sp + i] * wv;
        }
        const o = y * rowLen;
        for (let i = 0; i < rowLen; i++) out[o + i] = clamp8(acc[i]);
    }
    return out;
}

// Level sizes: the source size, then halves (6144 -> 6144, 3072, 1536, 768 like make_tiles.py).
function levelSizes(src) {
    const out = [];
    for (let l = 0; l < LEVELS; l++) out.push(Math.max(1, Math.round(src / Math.pow(2, l))));
    return out;
}

function levelInfo(half, src) {
    return levelSizes(src).map(function (size, l) {
        return { level: l, size: size, cm_per_px: 2 * half / size, tiles: Math.ceil(size / TILE) };
    });
}

// Writes <dir>/<L>/<tx>_<ty>.jpg for one already-rotated square RGB image. onTile() after each tile.
function makeTiles(img, dir, opts) {
    opts = opts || {};
    const q = opts.quality || JPEG_QUALITY;
    const sizes = levelSizes(img.w);
    let cur = img.rgb, curSize = img.w;
    let written = 0, bytes = 0;
    for (let l = 0; l < sizes.length; l++) {
        const size = sizes[l];
        // Each level from the one before it (halving with Lanczos-3) keeps the build quick; the
        // difference from resizing the source directly is under one level of 8-bit grey on average.
        if (size !== curSize) { cur = resize(cur, curSize, curSize, size, size); curSize = size; }
        const d = path.join(dir, String(l));
        fs.mkdirSync(d, { recursive: true });
        const n = Math.ceil(size / TILE);
        for (let ty = 0; ty < n; ty++) {
            for (let tx = 0; tx < n; tx++) {
                const x0 = tx * TILE, y0 = ty * TILE;
                const tw = Math.min(TILE, size - x0), th = Math.min(TILE, size - y0);
                const rgba = Buffer.alloc(tw * th * 4);
                for (let y = 0; y < th; y++) {
                    let sp = ((y0 + y) * size + x0) * 3, dp = y * tw * 4;
                    for (let x = 0; x < tw; x++, sp += 3, dp += 4) { rgba[dp] = cur[sp]; rgba[dp + 1] = cur[sp + 1]; rgba[dp + 2] = cur[sp + 2]; rgba[dp + 3] = 255; }
                }
                const jpg = encodeJpeg({ data: rgba, width: tw, height: th }, q).data;
                fs.writeFileSync(path.join(d, tx + "_" + ty + ".jpg"), jpg);
                written++; bytes += jpg.length;
                if (opts.onTile) opts.onTile();
                if (opts.shouldStop && opts.shouldStop()) throw new Error("stopped");
            }
        }
    }
    return { tiles: written, bytes: bytes };
}

// OrthographicWidth from a DA_MM_<Map>.uexp (unversioned properties, so no names): the first double that is a
// whole number of centimetres between 0.5 km and 50 km. Returns null when nothing fits.
function readOrthoWidth(uexp) {
    for (let p = 0; p + 8 <= uexp.length; p++) {
        const v = uexp.readDoubleLE(p);
        if (Number.isFinite(v) && v >= 50000 && v <= 5000000 && Math.abs(v - Math.round(v)) < 1e-6) return v;
    }
    return null;
}

// ---- Steam / game folder ----
function steamLibraries() {
    const roots = [];
    if (process.platform === "win32") {
        const { spawnSync } = require("child_process");
        const keys = ["HKCU\\Software\\Valve\\Steam", "HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", "HKLM\\SOFTWARE\\Valve\\Steam"];
        for (const k of keys) {
            for (const v of ["SteamPath", "InstallPath"]) {
                try {
                    const r = spawnSync("reg", ["query", k, "/v", v], { encoding: "utf8", windowsHide: true, timeout: 5000 });
                    const m = r.status === 0 && /REG_[A-Z_]+\s+(.+?)\s*$/m.exec(r.stdout || "");
                    if (m) roots.push(m[1].replace(/\//g, "\\"));
                } catch (e) {}
            }
        }
        roots.push("C:\\Program Files (x86)\\Steam", "C:\\Program Files\\Steam");
    }
    const libs = [];
    for (const root of roots) {
        if (libs.indexOf(root) < 0) libs.push(root);
        try {
            const vdf = fs.readFileSync(path.join(root, "steamapps", "libraryfolders.vdf"), "utf8");
            for (const line of vdf.split(/\r?\n/)) {
                const m = /^\s*"path"\s+"(.+)"\s*$/.exec(line);
                if (m) { const lib = m[1].replace(/\\\\/g, "\\"); if (libs.indexOf(lib) < 0) libs.push(lib); }
            }
        } catch (e) {}
    }
    return libs;
}

function paksDir(game) { return path.join(game, "arr", "Content", "Paks"); }

// The installer's game folder (HKCU\Software\RailLink GameDir), or null.
function installerGameDir() {
    if (process.platform !== "win32") return null;
    try {
        const { spawnSync } = require("child_process");
        const r = spawnSync("reg", ["query", "HKCU\\Software\\RailLink", "/v", "GameDir"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
        const m = r.status === 0 && /REG_[A-Z_]+\s+(.+?)\s*$/m.exec(r.stdout || "");
        return m ? m[1] : null;
    } catch (e) { return null; }
}

// The Railroads Online folder: the given one (rrmap.json game_dir), env RAILLINK_GAME_DIR, the installer's choice,
// then the Steam libraries (like the installer: SteamPath/InstallPath, then libraryfolders.vdf).
function findGame(extra) {
    const tries = [];
    if (extra) tries.push(extra);
    if (process.env.RAILLINK_GAME_DIR) tries.push(process.env.RAILLINK_GAME_DIR);
    const inst = installerGameDir();
    if (inst) tries.push(inst);
    for (const lib of steamLibraries()) tries.push(path.join(lib, "steamapps", "common", "Railroads Online"));
    for (const g of tries) {
        try { if (listPaks(g).length) return g; } catch (e) {}
    }
    return null;
}

function listPaks(game) {
    const dir = paksDir(game);
    return fs.readdirSync(dir).filter(function (n) { return /\.pak$/i.test(n); }).sort().map(function (n) { return path.join(dir, n); });
}

// Size and mtime of every pak; maps.json keeps it, and a different stamp (game update) rebuilds the tiles.
function pakStamp(game) {
    return {
        format: FORMAT,
        paks: listPaks(game).map(function (f) { const s = fs.statSync(f); return { name: path.basename(f), size: s.size, mtime: Math.round(s.mtimeMs) }; }),
    };
}

function sameStamp(a, b) { return !!a && !!b && JSON.stringify(a) === JSON.stringify(b); }

// Reads <out>/maps.json and says whether it is current for this game ({ok, reason}).
function artStatus(out, game) {
    let doc = null;
    try { doc = JSON.parse(fs.readFileSync(path.join(out, "maps.json"), "utf8").replace(/^\uFEFF/, "")); } catch (e) { return { ok: false, reason: "missing" }; }
    if (!game) return { ok: true, reason: "no game folder to compare with" };
    let now;
    try { now = pakStamp(game); } catch (e) { return { ok: true, reason: "game paks not readable" }; }
    if (!doc.pak_stamp) return { ok: false, reason: "no pak_stamp (built by the old Python tools)" };
    if (!sameStamp(doc.pak_stamp, now)) return { ok: false, reason: "the game files changed" };
    return { ok: true, reason: "current" };
}

function kindOf(name) {
    if (/^maxi/i.test(name)) return "maxi";
    if (/^mini/i.test(name)) return "mini";
    if (/^height/i.test(name)) return "height";
    return null;
}

// Finds every map texture and DA_MM in the paks: { maps: {Map: {kinds: {maxi: {pak, entry, name}}, da}}, paks }
function scan(game, log, key) {
    const maps = {};
    const opened = [];
    for (const file of listPaks(game)) {
        let pak;
        try {
            pak = extractPak(file, {
                key: key,
                filter: function (n) { return /\/minimapFirstData\/(LargeMaps\/[^/]+\/[^/]+|Blueprint\/DA_MM_[^/]+)\.uexp$/.test(n); },
            });
        } catch (e) {
            log("skipped " + path.basename(file) + ": " + e.message);
            continue;
        }
        if (!pak.entries.length) { pak.close(); continue; }
        opened.push(pak);
        for (const e of pak.entries) {
            let m = /\/LargeMaps\/([^/]+)\/([^/]+)\.uexp$/.exec(e.name);
            if (m) {
                if (!MAP_KEY_RE.test(m[1])) continue;
                const kind = kindOf(m[2]);
                if (!kind) continue;
                const rec = maps[m[1]] = maps[m[1]] || { kinds: {}, da: null };
                const prev = rec.kinds[kind];
                // Two textures of one kind: prefer the "AdjustedColors" one (what the game's big map shows).
                if (!prev || (/adjusted/i.test(m[2]) && !/adjusted/i.test(prev.name))) rec.kinds[kind] = { pak: pak, entry: e, name: m[2] };
                continue;
            }
            m = /\/DA_MM_([^/]+)\.uexp$/.exec(e.name);
            if (m && MAP_KEY_RE.test(m[1])) {
                const rec = maps[m[1]] = maps[m[1]] || { kinds: {}, da: null };
                rec.da = { pak: pak, entry: e };
            }
        }
    }
    return { maps: maps, paks: opened };
}

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) {} }

function writeJsonAtomic(file, doc) {
    const tmp = file + ".tmp" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 1));
    fs.renameSync(tmp, file);
}

function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

// Swaps <tmp> in as <out>: old -> <out>.old, tmp -> out, drop old. Retries while Windows holds a file open.
function swapIn(tmp, out) {
    const old = out + ".old";
    rmrf(old);
    for (let i = 0; i < 25; i++) {
        try {
            if (fs.existsSync(out)) fs.renameSync(out, old);
            fs.renameSync(tmp, out);
            rmrf(old);
            return;
        } catch (e) {
            if (i === 24) throw e;
            if (!fs.existsSync(out) && fs.existsSync(old) && !fs.existsSync(tmp)) return;
            sleepSync(400);
        }
    }
}

// Builds <out> (e.g. <app>\art\game) from the game's paks. opts: { game, out, log, status(file), key, quality,
// shouldStop() }. Progress goes to <out>-build.json ({state, done, total, map, kind, ...}) for /api/status.
function build(opts) {
    const log = opts.log || function (m) { console.log("RailLink art: " + m); };
    const game = opts.game;
    const out = path.resolve(opts.out);
    const statusFile = out + "-build.json";
    const tmp = out + ".tmp";
    const started = Date.now();
    const status = { state: "building", started: new Date(started).toISOString(), pid: process.pid, done: 0, total: 0, map: null, kind: null };
    const put = function () { try { fs.mkdirSync(path.dirname(statusFile), { recursive: true }); writeJsonAtomic(statusFile, status); } catch (e) {} };
    put();
    let scanned = null;
    try {
        if (!game) throw new Error("Railroads Online was not found in the Steam libraries");
        const stamp = pakStamp(game);
        log("reading the map images from " + paksDir(game) + " (read-only)");
        scanned = scan(game, log, opts.key);
        const keys = Object.keys(scanned.maps).filter(function (k) { return Object.keys(scanned.maps[k].kinds).length; }).sort();
        if (!keys.length) throw new Error("no map images found in the game's pak files");
        rmrf(tmp);
        fs.mkdirSync(tmp, { recursive: true });
        const manifest = {
            tile: TILE, rotated: 180, ext: "jpg", format: FORMAT,
            note: "tile (tx,ty) level L covers X in [half-(tx+1)*tile*cm, half-tx*tile*cm], same for Y",
            built_by: "RailLink mapart.js", built_at: new Date().toISOString(), pak_stamp: stamp, maps: {},
        };
        const per = levelSizes(6144).reduce(function (s, size) { const n = Math.ceil(size / TILE); return s + n * n; }, 0);
        status.total = keys.reduce(function (s, k) { return s + Object.keys(scanned.maps[k].kinds).length; }, 0) * per;
        put();
        let bytes = 0, tiles = 0;
        for (const key of keys) {
            const rec = scanned.maps[key];
            let width = null, widthFrom = "DA_MM_" + key;
            if (rec.da) { try { width = readOrthoWidth(rec.da.pak.read(rec.da.entry)); } catch (e) { log(key + ": DA_MM_" + key + " not readable: " + e.message); } }
            if (!width) { width = KNOWN_WIDTH[key] || null; widthFrom = "built-in value"; }
            if (!width) { log(key + ": map size unknown (no DA_MM_" + key + "), skipped"); continue; }
            const half = width / 2;
            const entry = { half: half, width_from: widthFrom, source_px: 0, levels: [], kinds: {} };
            for (const kind of ["maxi", "mini", "height"]) {
                const k = rec.kinds[kind];
                if (!k) continue;
                status.map = key; status.kind = kind; put();
                const t0 = Date.now();
                const img = decodeTexture(k.pak.read(k.entry), { rotate180: true });
                if (img.w !== img.h) { log(key + " " + kind + ": not square (" + img.w + "x" + img.h + "), skipped"); continue; }
                if (!entry.source_px) { entry.source_px = img.w; entry.levels = levelInfo(half, img.w); }
                else if (img.w !== entry.source_px) {
                    // keep one grid per map: resample to the first kind's size
                    img.rgb = resize(img.rgb, img.w, img.h, entry.source_px, entry.source_px); img.w = img.h = entry.source_px;
                }
                const r = makeTiles(img, path.join(tmp, key, kind), {
                    quality: opts.quality,
                    shouldStop: opts.shouldStop,
                    onTile: function () { status.done++; if (status.done % 25 === 0) put(); },
                });
                bytes += r.bytes; tiles += r.tiles;
                entry.kinds[kind] = k.name;
                log(key + " " + kind + ": " + k.name + " (" + img.w + " px " + img.fmt + ") -> " + r.tiles + " tiles in " + ((Date.now() - t0) / 1000).toFixed(1) + " s");
            }
            if (entry.source_px) manifest.maps[key] = entry;
        }
        if (!Object.keys(manifest.maps).length) throw new Error("no map could be built");
        manifest.bytes = bytes; manifest.tiles = tiles;
        manifest.seconds = Math.round((Date.now() - started) / 100) / 10;
        fs.writeFileSync(path.join(tmp, "maps.json"), JSON.stringify(manifest, null, 1));
        swapIn(tmp, out);
        status.state = "done"; status.done = status.total; status.map = status.kind = null;
        status.seconds = manifest.seconds; status.bytes = bytes; status.tiles = tiles; status.maps = Object.keys(manifest.maps);
        put();
        log("done: " + Object.keys(manifest.maps).join(", ") + ", " + tiles + " tiles, " + (bytes / 1048576).toFixed(1) + " MB in " + manifest.seconds + " s -> " + out);
        return status;
    } catch (e) {
        rmrf(tmp);
        status.state = "failed"; status.error = e.message; put();
        log("failed: " + e.message);
        throw e;
    } finally {
        if (scanned) for (const p of scanned.paks) p.close();
    }
}

function readBuildStatus(out) {
    try { return JSON.parse(fs.readFileSync(path.resolve(out) + "-build.json", "utf8")); } catch (e) { return null; }
}

module.exports = {
    extractPak, decodeEntry, decodeTexture, texInfo, makeTiles, resize, levelSizes, levelInfo, readOrthoWidth,
    steamLibraries, findGame, listPaks, pakStamp, sameStamp, artStatus, scan, build, readBuildStatus, keyBuffer,
    aesDecrypt, KNOWN_WIDTH, FORMAT, TILE, MAP_KEY_RE, DEFAULT_KEY_HEX,
};

if (require.main === module) {
    const a = process.argv.slice(2);
    const game = a[0] || findGame();
    const out = a[1] || path.resolve(__dirname, "..", "RRMap", "art", "game");
    try { build({ game: game, out: out }); } catch (e) { process.exitCode = 1; }
}
