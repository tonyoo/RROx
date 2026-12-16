// Client side of the Phase 5 hub protocol, used by server.js when ipc is "auto" or "hub".
// Reads <bridge>\hub.json for the port and <bridge>\hub.token for the secret (never logged),
// authenticates, subscribes to world/tracks/events and forwards commands. Any failure just
// marks it disconnected; server.js then uses the file bridge until a reconnect succeeds.

const net = require("net");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { EventEmitter } = require("events");

const MAX_LINE = 64 * 1024;

class HubClient extends EventEmitter {
    constructor(bridgeDir, opts) {
        super();
        this.bridgeDir = bridgeDir; // XZX-53: a folder, or a function returning the folder in use now
        this.dir = () => (typeof this.bridgeDir === "function" ? this.bridgeDir() : this.bridgeDir);
        this.clientName = (opts && opts.client) || "rrmap";
        this.clientId = this.clientName + "-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
        this.state = "off";          // off | connecting | connected
        this.lastError = "";
        this.hubInfo = null;
        this.connectedAt = 0;
        this.lastSeen = 0;
        this.nextReq = 1;
        this.pending = new Map();
        this.sock = null;
        this.stopped = true;
    }
    start() {
        this.stopped = false;
        this.connect();
        this.pinger = setInterval(() => this.heartbeat(), 2000);
        return this;
    }
    stop() {
        this.stopped = true;
        clearInterval(this.pinger);
        clearTimeout(this.retry);
        if (this.sock) this.sock.destroy();
    }
    readInfo() {
        const info = JSON.parse(fs.readFileSync(path.join(this.dir(), "hub.json"), "utf8").replace(/^\uFEFF/, ""));
        const port = Number(info.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("hub.json has no port");
        return info;
    }
    fail(msg) {
        if (msg && msg !== this.lastError) this.lastError = msg;
        const was = this.state;
        this.state = "off";
        if (this.sock) { const s = this.sock; this.sock = null; s.destroy(); }
        this.pending.forEach((p) => { clearTimeout(p.timer); p.reject(new Error("hub disconnected")); });
        this.pending.clear();
        if (was === "connected") this.emit("down", msg);
        if (!this.stopped) {
            clearTimeout(this.retry);
            this.retry = setTimeout(() => this.connect(), 3000);
        }
    }
    connect() {
        if (this.stopped || this.state !== "off") return;
        let info, token;
        try {
            info = this.readInfo();
            token = fs.readFileSync(path.join(this.dir(), "hub.token"), "utf8").trim();
            if (!token) throw new Error("hub.token is empty");
        } catch (e) {
            this.fail(e.code === "ENOENT" ? "hub not running (no hub.json / hub.token)" : (e.message || "hub files unreadable"));
            return;
        }
        this.state = "connecting";
        this.hubInfo = info;
        const sock = net.connect({ host: "127.0.0.1", port: Number(info.port) });
        this.sock = sock;
        let buf = "";
        sock.setEncoding("utf8");
        sock.setNoDelay(true);
        sock.setTimeout(4000, () => this.fail("hub timed out"));
        sock.on("connect", () => {
            this.send({ t: "hello", v: 1, client: this.clientName, client_id: this.clientId, pid: process.pid });
        });
        sock.on("data", (chunk) => {
            buf += chunk;
            if (buf.length > MAX_LINE * 2 && buf.indexOf("\n") < 0) { this.fail("hub line too long"); return; }
            let i;
            while ((i = buf.indexOf("\n")) >= 0) {
                const line = buf.slice(0, i);
                buf = buf.slice(i + 1);
                if (!line) continue;
                let msg;
                try { msg = JSON.parse(line); } catch (e) { continue; }
                this.onMessage(msg, token);
            }
        });
        sock.on("error", (e) => this.fail(e.code === "ECONNREFUSED" ? "hub not running (connection refused)" : e.message));
        sock.on("close", () => { if (this.sock === sock) this.fail(this.lastError || "hub closed the connection"); });
    }
    send(obj) {
        if (!this.sock || this.sock.destroyed) return false;
        this.sock.write(JSON.stringify(obj) + "\n");
        return true;
    }
    onMessage(msg, token) {
        this.lastSeen = Date.now();
        if (msg.t === "challenge") {
            const mac = crypto.createHmac("sha256", token).update(String(msg.nonce) + this.clientId).digest("hex");
            this.send({ t: "auth", mac: mac });
            return;
        }
        if (msg.t === "res" && msg.id === 0) {
            if (!msg.ok) { this.fail("hub refused the token"); return; }
            this.state = "connected";
            this.lastError = "";
            this.connectedAt = Date.now();
            this.send({ t: "req", id: this.nextReq++, op: "sub", topics: ["world", "tracks", "events"] });
            this.emit("up");
            return;
        }
        if (msg.t === "res") {
            const p = this.pending.get(msg.id);
            if (p) { this.pending.delete(msg.id); clearTimeout(p.timer); p.resolve(msg); }
            return;
        }
        if (msg.t === "ev") { this.emit("ev", msg.topic, msg.data || {}); return; }
    }
    heartbeat() {
        if (this.state !== "connected") return;
        if (Date.now() - this.lastSeen > 5000) { this.fail("hub stopped answering"); return; }
        this.request({ op: "ping" }, 3000).catch(() => {});
    }
    request(body, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (this.state !== "connected") { reject(new Error("hub not connected")); return; }
            const id = this.nextReq++;
            const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("hub timeout")); }, timeoutMs || 2500);
            this.pending.set(id, { resolve, reject, timer });
            this.send(Object.assign({ t: "req", id: id }, body));
        });
    }
    status() {
        return {
            state: this.state,
            port: this.hubInfo ? this.hubInfo.port : null,
            hub_id: this.hubInfo ? this.hubInfo.hub_id : null,
            hub_pid: this.hubInfo ? this.hubInfo.pid : null,
            connected_for_s: this.state === "connected" ? Math.round((Date.now() - this.connectedAt) / 1000) : null,
            last_error: this.state === "connected" ? "" : this.lastError,
        };
    }
}

module.exports = { HubClient };
