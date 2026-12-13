// Shared bridge access for server.js (the map) and hub.js (the Phase 5 hub).
// Reads the RRWorld snapshot/event files, writes inbox lines under inbox.lock, and watches the
// bridge folder (Phase 6: fs.watch plus a 1 s safety poll) so clients hear about a new snapshot
// as soon as RRWorld renames it into place. Node built-ins only.

const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");

const CONTROLS = new Set(["regulator", "brake", "reverser", "whistle", "handvalve", "generator"]);
const RESCUE_MODES = new Set(["rerail_nearest", "rerail_first", "respawn"]);
const NAME_MAX = 40;
// XZX-36: an auto-stop command carries its route (up to AP_MAX_POINTS points), so inbox lines may be up to 16 KB.
// RRWorld's config.max_line_bytes must be at least this (16384 since XZX-36).
const LINE_MAX = 16384;
const AP_MAX_POINTS = 600;
const AP_MAX_MS = 25;

function autopilotArgs(args, hexId) {
    const action = String(args.action || "");
    if (action === "disengage") {
        // XZX-39: all = true (or id "all") disengages every train on autopilot
        if (args.all === true || String(args.id == null ? "" : args.id).toLowerCase() === "all") return { action: "disengage", all: true };
        if (args.all != null && args.all !== false) throw new Error("bad autopilot all");
        const out = { action: "disengage" };
        if (args.id != null && args.id !== "") out.id = hexId(args.id);
        return out;
    }
    // XZX-44: switch the cutoff pressure hold on / off for one running train
    if (action === "hold_pressure") {
        if (typeof args.enabled !== "boolean") throw new Error("bad autopilot enabled");
        return { action: "hold_pressure", id: hexId(args.id), enabled: args.enabled };
    }
    if (action !== "engage") throw new Error("bad autopilot action");
    const mode = String(args.mode || "");
    if (mode !== "cruise" && mode !== "auto_stop") throw new Error("bad autopilot mode");
    const target = Number(args.target_ms);
    if (!Number.isFinite(target) || target < 0.5 || target > AP_MAX_MS) throw new Error("bad target speed");
    const out = { action: "engage", id: hexId(args.id), mode: mode, target_ms: Math.round(target * 100) / 100 };
    // XZX-44: optional cutoff pressure hold for this run (RRWorld default: config.autopilot_hold_pressure)
    if (args.hold_pressure != null) {
        if (typeof args.hold_pressure !== "boolean") throw new Error("bad hold_pressure");
        out.hold_pressure = args.hold_pressure;
    }
    if (mode === "auto_stop") {
        const pts = args.points;
        if (!Array.isArray(pts) || pts.length < 2 || pts.length > AP_MAX_POINTS) throw new Error("bad route points (2.." + AP_MAX_POINTS + ")");
        out.points = pts.map(function (p) {
            if (!Array.isArray(p) || p.length < 2 || p.length > 3) throw new Error("bad route point");
            const xyz = [Number(p[0]), Number(p[1]), Number(p[2] == null ? 0 : p[2])];
            if (!xyz.every(function (v) { return Number.isFinite(v) && Math.abs(v) < 1e8; })) throw new Error("bad route point");
            return xyz.map(Math.round);
        });
        const stop = Number(args.stop_cm);
        if (!Number.isFinite(stop) || stop <= 0 || stop > 1e8) throw new Error("bad stop distance");
        out.stop_cm = Math.round(stop);
        const tol = args.tol_cm == null ? 300 : Number(args.tol_cm);
        if (!Number.isFinite(tol) || tol < 50 || tol > 3000) throw new Error("bad stop tolerance");
        out.tol_cm = Math.round(tol);
        ["train_mass_kg", "loco_mass_kg"].forEach(function (k) {
            if (args[k] == null) return;
            const v = Number(args[k]);
            if (!Number.isFinite(v) || v <= 0 || v > 1e8) throw new Error("bad " + k);
            out[k] = Math.round(v);
        });
    }
    return out;
}

function stripControls(value) {
    return String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "");
}

module.exports = function makeBridge(BRIDGE) {
    function readSnapshot(name) {
        const full = path.join(BRIDGE, name);
        let buf;
        try {
            buf = fs.readFileSync(full);
        } catch (e) {
            if (e.code === "ENOENT") return { missing: true };
            return { error: e.message };
        }
        let data;
        try {
            data = JSON.parse(buf.toString("utf8"));
        } catch (e) {
            return { torn: true };
        }
        const actual = String(buf.length).padStart(10, "0");
        if (!data || data.complete !== true || String(data.bytes) !== actual) return { torn: true };
        return { data: data };
    }

    function sleep(ms) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    }

    function withInboxLock(fn) {
        fs.mkdirSync(BRIDGE, { recursive: true });
        const lock = path.join(BRIDGE, "inbox.lock");
        const deadline = Date.now() + 2000;
        let fd = null;
        while (Date.now() < deadline) {
            try {
                fd = fs.openSync(lock, "wx");
                fs.writeSync(fd, String(process.pid));
                break;
            } catch (e) {
                try {
                    const st = fs.statSync(lock);
                    if (Date.now() - st.mtimeMs > 5000) fs.unlinkSync(lock);
                } catch (err) {}
                sleep(40);
            }
        }
        if (fd === null) throw new Error("inbox is busy");
        try {
            return fn();
        } finally {
            fs.closeSync(fd);
            try { fs.unlinkSync(lock); } catch (e) {}
        }
    }

    function nextId() {
        let last = 0;
        try {
            const seq = JSON.parse(fs.readFileSync(path.join(BRIDGE, "ipc_seq.json"), "utf8"));
            ["last_seen_id", "last_done_id"].forEach(function (name) {
                const n = Number(seq[name]);
                if (Number.isFinite(n) && n > last) last = n;
            });
        } catch (e) {}
        try {
            const text = fs.readFileSync(path.join(BRIDGE, "inbox.jsonl"), "utf8");
            text.split(/\n/).forEach(function (line) {
                const m = line.match(/"id"\s*:\s*(\d+)/);
                if (m) last = Math.max(last, Number(m[1]));
            });
        } catch (e) {}
        return last + 1;
    }

    function hexId(value) {
        const id = String(value == null ? "" : value).replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
        if (!id) throw new Error("bad id");
        return id;
    }

    function buildCommand(body) {
        const cmd = body && body.cmd;
        const args = body && body.args || {};
        if (cmd === "ping") return { cmd: "ping", args: {} };
        if (cmd === "switch") {
            const state = Number(args.state);
            if (!Number.isInteger(state) || state < 0 || state > 6) throw new Error("bad switch state");
            return { cmd: "switch", args: { id: hexId(args.id), state: state } };
        }
        if (cmd === "engine_control") {
            const control = String(args.control || "");
            const value = Number(args.value);
            if (!CONTROLS.has(control) || !Number.isFinite(value)) throw new Error("bad engine control");
            return { cmd: "engine_control", args: { id: hexId(args.id), control: control, value: value } };
        }
        if (cmd === "set_car_brake") {
            // Host only (RRWorld checks is_host). value is clamped to 0..1; scope "train" applies it to the coupled chain.
            const value = args.value === null || args.value === undefined || args.value === "" ? NaN : Number(args.value);
            if (!Number.isFinite(value)) throw new Error("bad brake value");
            const scope = args.scope === "train" ? "train" : "car";
            return { cmd: "set_car_brake", args: { id: hexId(args.id), value: Math.max(0, Math.min(1, value)), scope: scope } };
        }
        if (cmd === "rescue_car") {
            // Stuck-car rescue (host only; RRWorld also needs config.allow_rescue_car = true). Uncouples, then
            // rerails (nearest plain track or the highest-numbered track) or deletes and respawns the car.
            const mode = String(args.mode || "rerail_nearest");
            if (!RESCUE_MODES.has(mode)) throw new Error("bad rescue mode");
            return { cmd: "rescue_car", args: { id: hexId(args.id), mode: mode, save_first: args.save_first === true } };
        }
        if (cmd === "uncouple_car") {
            // Host only. Opens one coupler via ServerSetRaycastCoupler. end is "front" or "rear".
            const end = String(args.end || "");
            if (end !== "front" && end !== "rear") throw new Error("bad end");
            return { cmd: "uncouple_car", args: { id: hexId(args.id), end: end } };
        }
        if (cmd === "rename_frame") {
            // In-game rename (host only; RRWorld checks is_host). Same text rules as map-side names.
            const out = { id: hexId(args.id) };
            ["name", "number"].forEach(function (k) {
                if (args[k] === undefined || args[k] === null) return;
                if (typeof args[k] !== "string" && typeof args[k] !== "number") throw new Error("bad " + k);
                const v = stripControls(args[k]).trim();
                if (Array.from(v).length > NAME_MAX) throw new Error(k + " too long (max " + NAME_MAX + ")");
                out[k] = v;
            });
            if (out.name === undefined && out.number === undefined) throw new Error("nothing to rename");
            return { cmd: "rename_frame", args: out };
        }
        if (cmd === "autopilot") {
            // XZX-36 cruise control / auto-stop (host only; RRWorld checks is_host and config.allow_autopilot).
            return { cmd: "autopilot", args: autopilotArgs(args, hexId) };
        }
        if (cmd === "mu_sync") {
            // XZX-37 MU sync on / off for the multi-loco train of loco `id` (host only; RRWorld checks is_host).
            if (typeof args.enabled !== "boolean") throw new Error("bad mu_sync enabled");
            return { cmd: "mu_sync", args: { id: hexId(args.id), enabled: args.enabled } };
        }
        if (cmd === "teleport") {
            const x = Number(args.x);
            const y = Number(args.y);
            const z = Number(args.z);
            if (![x, y, z].every(Number.isFinite)) throw new Error("bad teleport");
            return { cmd: "teleport", args: { x: x, y: y, z: z } };
        }
        throw new Error("command not available");
    }

    function appendCommand(built) {
        return withInboxLock(function () {
            const id = nextId();
            const ts = Math.floor(Date.now() / 1000);
            const line = JSON.stringify({ v: 1, id: id, ts: ts, cmd: built.cmd, args: built.args });
            if (Buffer.byteLength(line) > LINE_MAX) throw new Error("line too long");
            fs.appendFileSync(path.join(BRIDGE, "inbox.jsonl"), line + "\n");
            return { id: id, ts: ts, cmd: built.cmd, line: line };
        });
    }

    function readEvents(after) {
        let text = "";
        try {
            text = fs.readFileSync(path.join(BRIDGE, "events.jsonl"), "utf8");
        } catch (e) {
            return [];
        }
        const out = [];
        text.split(/\n/).forEach(function (line) {
            if (!line) return;
            try {
                const row = JSON.parse(line);
                if (Number(row.seq) > after) out.push(row);
            } catch (e) {}
        });
        return out.slice(-50);
    }

    // Watches BRIDGE and emits:
    //   "world"  (snapshot data)  when world.json holds a new complete snapshot (new seq, t or boot_id)
    //   "tracks" ({seq})          when world_tracks.json has a new seq
    //   "events" (rows)           for events.jsonl rows newer than the last seen seq
    // fs.watch gives the low-latency path; the poll is the safety net when watch is unavailable.
    class BridgeWatcher extends EventEmitter {
        constructor(opts) {
            super();
            this.pollMs = (opts && opts.pollMs) || 1000;
            this.watching = false;
            this.watchError = "";
            this.watcher = null;
            this.timers = {};
            this.lastWorldKey = "";
            this.lastTracksSeq = null;
            this.lastEventSeq = null;
            this.lastWorld = null;
            this.lastWorldAt = 0;
            this.stamps = {};
            this.stopped = false;
        }
        start() {
            this.checkAll(true);
            this.poll = setInterval(() => this.checkAll(false), this.pollMs);
            this.tryWatch();
            return this;
        }
        stop() {
            this.stopped = true;
            clearInterval(this.poll);
            clearTimeout(this.rewatch);
            Object.keys(this.timers).forEach((k) => clearTimeout(this.timers[k]));
            if (this.watcher) { try { this.watcher.close(); } catch (e) {} }
            this.watcher = null;
            this.watching = false;
        }
        tryWatch() {
            if (this.stopped) return;
            try {
                fs.mkdirSync(BRIDGE, { recursive: true });
                this.watcher = fs.watch(BRIDGE, { persistent: false }, (evt, file) => this.onFsEvent(file));
                this.watcher.on("error", (e) => this.onWatchFail(e));
                this.watching = true;
                this.watchError = "";
            } catch (e) {
                this.onWatchFail(e);
            }
        }
        onWatchFail(e) {
            this.watching = false;
            this.watchError = (e && e.message) || "watch failed";
            if (this.watcher) { try { this.watcher.close(); } catch (err) {} }
            this.watcher = null;
            clearTimeout(this.rewatch);
            this.rewatch = setTimeout(() => this.tryWatch(), 5000);
        }
        onFsEvent(file) {
            const name = String(file || "");
            let kind = null;
            if (name === "" ) kind = "all";
            else if (name.startsWith("world.json")) kind = "world";
            else if (name.startsWith("world_tracks.json")) kind = "tracks";
            else if (name.startsWith("events")) kind = "events";
            if (!kind) return;
            // RRWorld writes a .tmp, deletes the target, then renames; wait a moment for the rename.
            clearTimeout(this.timers[kind]);
            this.timers[kind] = setTimeout(() => {
                if (kind === "all") this.checkAll(false);
                else this.check(kind, false);
            }, 15);
        }
        changed(file) {
            try {
                const st = fs.statSync(path.join(BRIDGE, file));
                const key = st.size + ":" + st.mtimeMs;
                if (this.stamps[file] === key) return false;
                this.stamps[file] = key;
                return true;
            } catch (e) {
                if (this.stamps[file] === "missing") return false;
                this.stamps[file] = "missing";
                return false;
            }
        }
        checkAll(first) {
            this.check("world", first);
            this.check("tracks", first);
            this.check("events", first);
        }
        check(kind, first) {
            try {
                if (kind === "world") {
                    if (!this.changed("world.json") && !first) return;
                    const snap = readSnapshot("world.json");
                    if (!snap.data) { delete this.stamps["world.json"]; return; }
                    const d = snap.data;
                    const key = [d.boot_id, d.seq, d.t].join("|");
                    if (key === this.lastWorldKey) return;
                    this.lastWorldKey = key;
                    this.lastWorld = d;
                    this.lastWorldAt = Date.now();
                    this.emit("world", d);
                } else if (kind === "tracks") {
                    if (!this.changed("world_tracks.json") && !first) return;
                    const snap = readSnapshot("world_tracks.json");
                    if (!snap.data) { delete this.stamps["world_tracks.json"]; return; }
                    const seq = snap.data.seq;
                    if (seq === this.lastTracksSeq) return;
                    this.lastTracksSeq = seq;
                    this.emit("tracks", { seq: seq, level: snap.data.level });
                } else if (kind === "events") {
                    if (!this.changed("events.jsonl") && !first) return;
                    const rows = readEvents(this.lastEventSeq == null ? 0 : this.lastEventSeq);
                    if (!rows.length) return;
                    const top = rows.reduce((m, r) => Math.max(m, Number(r.seq) || 0), 0);
                    const firstRun = this.lastEventSeq == null;
                    // events.jsonl rotates; a lower top seq means a new file or a new counter.
                    if (!firstRun && top < this.lastEventSeq) this.lastEventSeq = 0;
                    const fresh = firstRun ? [] : rows.filter((r) => Number(r.seq) > this.lastEventSeq);
                    this.lastEventSeq = Math.max(top, this.lastEventSeq || 0);
                    if (fresh.length) this.emit("events", fresh);
                }
            } catch (e) {
                this.emit("warn", e);
            }
        }
        status() {
            return { watching: this.watching, watch_error: this.watchError, poll_ms: this.pollMs,
                last_world_ms_ago: this.lastWorldAt ? Date.now() - this.lastWorldAt : null };
        }
    }

    return { BRIDGE, CONTROLS, NAME_MAX, stripControls, readSnapshot, readEvents, nextId, withInboxLock, appendCommand, buildCommand, hexId, BridgeWatcher };
};
