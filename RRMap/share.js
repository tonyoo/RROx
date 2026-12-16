// Invite links for the RailLink map (XZX-29).
//   - The host (localhost) makes one-time "view" or "full" links.
//   - The first redeem swaps the token for a session cookie and burns the token.
//   - Tokens and sessions live in memory only, so every map restart wipes all of them.
//   - XZX-57: a redeemed session can be picked up again after the visitor closes and reopens the browser:
//     by its cookie, or (host setting "Remember by IP", default on) by the same client IP. Still memory only.
//     Sessions are wiped when the game restarts or the world is reloaded (server.js watches world.json).
//   - Remote access is off unless rrmap.json {"remote": true} (or RRMAP_REMOTE=1): the server then binds
//     127.0.0.1 and nothing but this PC can connect.
"use strict";
const crypto = require("crypto");
const https = require("https");

const COOKIE = "rl_session";
const MAX_INVITES = 20;
const MAX_SESSIONS = 20;
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const FAIL_MAX = 15;

function b64url(buf) {
    return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function isLoopbackAddr(a) {
    return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

function loopbackHost(req) {
    return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(req.headers.host || ""));
}

// Local = the TCP peer is this PC, the Host header names this PC, and no proxy header says otherwise.
function isLocal(req) {
    if (!isLoopbackAddr(req.socket && req.socket.remoteAddress)) return false;
    if (!loopbackHost(req)) return false;
    const h = req.headers;
    if (h["x-forwarded-for"] || h["forwarded"] || h["x-real-ip"] || h["x-forwarded-host"]) return false;
    return true;
}

function parseCookies(req) {
    const out = {};
    String(req.headers.cookie || "").split(";").forEach(function (p) {
        const i = p.indexOf("=");
        if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
    });
    return out;
}

function peerIp(req) {
    return String((req.socket && req.socket.remoteAddress) || "?").replace(/^::ffff:/, "");
}

function createShare(opts) {
    let remote = !!opts.remote;   // XZX-41: can be switched live from Settings
    const port = opts.port;
    const log = opts.log || function () {};
    let publicHostCfg = String(opts.publicHost || "").trim();
    let publicPort = Number(opts.publicPort) || port;
    const ttlMs = Math.max(1, Number(opts.linkTtlHours) || 24) * 3600 * 1000;

    const invites = new Map();   // id -> {id, kind, token, created, expires, note}
    const byToken = new Map();   // sha256(token) -> id
    const sessions = new Map();  // secret -> {id, kind, created, ip, ua, inviteId, streams:Set, lastSeen}
    const bySecretHash = new Map(); // sha256(secret) -> secret
    const byIp = new Map();      // ip -> secret of the newest session from that ip (XZX-57 IP fallback)
    let rememberIp = opts.rememberIp !== false;   // XZX-57: host setting, default on
    const fails = new Map();     // ip -> [timestamps]
    let counter = 0;

    function hash(t) { return crypto.createHash("sha256").update(String(t)).digest("hex"); }
    function nextId(prefix) { counter += 1; return prefix + counter; }

    function prune() {
        const now = Date.now();
        invites.forEach(function (inv, id) {
            if (inv.expires <= now) { byToken.delete(hash(inv.token)); invites.delete(id); }
        });
    }

    function failedTooOften(ip) {
        const now = Date.now();
        const list = (fails.get(ip) || []).filter(function (t) { return now - t < FAIL_WINDOW_MS; });
        fails.set(ip, list);
        return list.length >= FAIL_MAX;
    }
    function noteFail(ip) {
        const list = fails.get(ip) || [];
        list.push(Date.now());
        fails.set(ip, list);
        if (fails.size > 500) fails.clear();
    }

    function sessionFor(req) {
        const cookie = parseCookies(req)[COOKIE];
        if (!cookie) return null;
        const secret = bySecretHash.get(hash(cookie));
        const s = secret ? sessions.get(secret) : null;
        if (s) { s.lastSeen = Date.now(); return { s: s, secret: secret }; }
        return null;
    }

    // XZX-57: {local, kind: "full" | "view" | null, session, setCookie}
    // setCookie is the session secret to hand back when the session was restored by IP (no valid cookie).
    function authorize(req) {
        if (isLocal(req)) return { local: true, kind: "full", session: null };
        if (!remote) return { local: false, kind: null, session: null };
        const hit = sessionFor(req);
        if (hit) return { local: false, kind: hit.s.kind, session: hit.s };
        if (rememberIp) {
            const ip = peerIp(req);
            const secret = byIp.get(ip);
            const s = secret ? sessions.get(secret) : null;
            if (s) {
                s.lastSeen = Date.now();
                log("session " + s.id + " (" + s.kind + ") restored by IP from " + ip + " at " + new Date().toISOString());
                return { local: false, kind: s.kind, session: s, setCookie: secret, restored: "ip" };
            }
        }
        return { local: false, kind: null, session: null };
    }

    function createInvite(kind) {
        if (!remote) throw httpError(409, "remote access is off; turn on Share the map in Settings");
        if (kind !== "view" && kind !== "full") throw httpError(400, "kind must be view or full");
        prune();
        if (invites.size >= MAX_INVITES) throw httpError(409, "too many open links; revoke some first");
        const token = b64url(crypto.randomBytes(24));
        const now = Date.now();
        const inv = { id: nextId("L"), kind: kind, token: token, created: now, expires: now + ttlMs };
        invites.set(inv.id, inv);
        byToken.set(hash(token), inv.id);
        log("invite " + inv.id + " (" + kind + ") created");
        return inv;
    }

    function peekInvite(token) {
        prune();
        const id = byToken.get(hash(token));
        return id ? invites.get(id) || null : null;
    }

    // Burns the token. Returns {secret, session} or null.
    function redeem(token, ip, ua) {
        if (failedTooOften(ip)) return { limited: true };
        const inv = /^[A-Za-z0-9_-]{20,64}$/.test(String(token)) ? peekInvite(token) : null;
        if (!inv) { noteFail(ip); return null; }
        if (sessions.size >= MAX_SESSIONS) return { full: true };
        invites.delete(inv.id);
        byToken.delete(hash(inv.token));
        const secret = b64url(crypto.randomBytes(32));
        const now = Date.now();
        const s = { id: nextId("S"), kind: inv.kind, created: now, lastSeen: now, ip: ip, ua: String(ua || "").slice(0, 200), inviteId: inv.id, streams: new Set() };
        sessions.set(secret, s);
        bySecretHash.set(hash(secret), secret);
        byIp.set(ip, secret);
        log("session " + s.id + " (" + s.kind + ") opened from " + ip + " with link " + inv.id + " at " + new Date(now).toISOString());
        return { secret: secret, session: s };
    }

    function revokeInvite(id) {
        const inv = invites.get(id);
        if (!inv) return false;
        invites.delete(id);
        byToken.delete(hash(inv.token));
        log("invite " + id + " revoked");
        return true;
    }

    function dropSession(secret, s) {
        sessions.delete(secret);
        bySecretHash.delete(hash(secret));
        if (byIp.get(s.ip) === secret) {
            byIp.delete(s.ip);
            // an older session from the same IP, if any, takes over the IP fallback
            sessions.forEach(function (o, osecret) { if (o.ip === s.ip) byIp.set(s.ip, osecret); });
        }
        s.streams.forEach(function (res) { try { res.destroy(); } catch (e) {} });
        s.streams.clear();
    }

    function revokeSession(id) {
        let found = false;
        sessions.forEach(function (s, secret) {
            if (s.id === id) { dropSession(secret, s); found = true; log("session " + id + " revoked"); }
        });
        return found;
    }

    function revokeAll() {
        invites.clear();
        byToken.clear();
        sessions.forEach(function (s, secret) { dropSession(secret, s); });
        byIp.clear();
        log("all links and sessions revoked");
    }

    // XZX-57: the game restarted or the world was reloaded: every shared session ends (open links stay).
    function wipeSessions(reason) {
        if (!sessions.size) return 0;
        const n = sessions.size;
        sessions.forEach(function (s, secret) { dropSession(secret, s); });
        byIp.clear();
        log("shared access wiped (" + reason + "): " + n + " session(s) ended at " + new Date().toISOString());
        return n;
    }

    function attachStream(auth, res) {
        if (!auth.session) return;
        auth.session.streams.add(res);
        res.on("close", function () { auth.session.streams.delete(res); });
    }

    function cookieHeader(secret) {
        // XZX-57: Max-Age keeps the cookie when the browser is closed and reopened; Lax still keeps it off cross-site POSTs.
        return COOKIE + "=" + secret + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000";
    }

    // ---- public address (for building the link the host copies) ----
    let detected = { ip: null, at: 0, pending: null };
    function detectPublicIp() {
        const now = Date.now();
        if (detected.ip && now - detected.at < 300000) return Promise.resolve(detected.ip);
        if (detected.pending) return detected.pending;
        detected.pending = new Promise(function (resolve) {
            const req = https.get({ host: "api.ipify.org", path: "/", timeout: 3000 }, function (res) {
                let body = "";
                res.setEncoding("utf8");
                res.on("data", function (c) { if (body.length < 100) body += c; });
                res.on("end", function () {
                    const ip = body.trim();
                    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { detected.ip = ip; detected.at = Date.now(); }
                    resolve(detected.ip);
                });
            });
            req.on("timeout", function () { req.destroy(); resolve(detected.ip); });
            req.on("error", function () { resolve(detected.ip); });
        }).then(function (v) { detected.pending = null; return v; });
        return detected.pending;
    }

    async function publicBase() {
        if (publicHostCfg) return { host: publicHostCfg, port: publicPort, source: "config" };
        if (!remote) return { host: null, port: publicPort, source: null };
        const ip = await detectPublicIp();
        return ip ? { host: ip, port: publicPort, source: "detected" } : { host: null, port: publicPort, source: null };
    }

    function linkUrl(base, inv) {
        const host = base.host && base.host.indexOf(":") >= 0 && base.host.charAt(0) !== "[" ? "[" + base.host + "]" : base.host;
        const hostPart = host ? host + ":" + base.port : "<your-public-ip>:" + base.port;
        return "http://" + hostPart + "/invite/" + inv.token;
    }

    async function state() {
        prune();
        const base = await publicBase();
        return {
            remote: remote,
            port: port,
            public: base,
            ttl_hours: ttlMs / 3600000,
            remember_by_ip: rememberIp,
            warning: "A visitor who used a link keeps their access when they close and reopen the browser. All shared access ends when RailLink restarts, when the game restarts or the world is reloaded, or when you reset it here. A full link can run host commands in your game until then.",
            forward: "Forward TCP " + port + " on your router to this PC and allow it in Windows Firewall. Do not forward the hub port (it stays on this PC).",
            invites: Array.from(invites.values()).map(function (i) {
                return { id: i.id, kind: i.kind, created: i.created, expires: i.expires, url: linkUrl(base, i) };
            }),
            sessions: Array.from(sessions.values()).map(function (s) {
                return { id: s.id, kind: s.kind, created: s.created, last_seen: s.lastSeen, ip: s.ip, ua: s.ua, streams: s.streams.size };
            }),
        };
    }

    return {
        get remote() { return remote; },
        // XZX-41: switch remote access on or off while the server runs.
        setRemote: function (on) { remote = !!on; },
        // XZX-41: the public host / port used to build invite links ("" / 0 = auto).
        setPublic: function (host, pport) {
            publicHostCfg = String(host || "").trim();
            publicPort = Number(pport) || port;
        },
        getPublic: function () { return { host: publicHostCfg, port: publicPort }; },
        isLocal: isLocal,
        peerIp: peerIp,
        authorize: authorize,
        createInvite: createInvite,
        peekInvite: peekInvite,
        redeem: redeem,
        revokeInvite: revokeInvite,
        revokeSession: revokeSession,
        revokeAll: revokeAll,
        wipeSessions: wipeSessions,
        get rememberIp() { return rememberIp; },
        setRememberIp: function (on) { rememberIp = !!on; log("remember by IP " + (rememberIp ? "on" : "off")); },
        attachStream: attachStream,
        cookieHeader: cookieHeader,
        publicBase: publicBase,
        linkUrl: linkUrl,
        state: state,
    };
}

function httpError(status, msg) {
    const e = new Error(msg);
    e.status = status;
    return e;
}

// XZX-55: invite pages follow the theme picked on the map (localStorage "raillink-theme", Auto = system).
const PAGE_STYLE = ":root{color-scheme:dark;--bg:#121814;--ink:#f3efe4;--panel:#141a16;--line:#3a463c;--muted:#b7b1a4;--accent:#e2a84a;--accent-ink:#121814}" +
    ":root[data-theme=light]{color-scheme:light;--bg:#e9e4d8;--ink:#1f2620;--panel:#faf7f0;--line:#c9c1ad;--muted:#5b6359;--accent:#b7791f;--accent-ink:#fffaf0}" +
    "body{font:16px/1.5 'Segoe UI',sans-serif;background:var(--bg);color:var(--ink);display:grid;place-items:center;min-height:100vh;margin:0}" +
    "main{max-width:420px;padding:24px;background:var(--panel);border:1px solid var(--line);border-radius:8px}" +
    "h1{font-size:20px;margin:0 0 8px}button{font:inherit;padding:8px 16px;border-radius:6px;border:1px solid var(--accent);background:var(--accent);color:var(--accent-ink);cursor:pointer}p{color:var(--muted)}";
const PAGE_THEME_SCRIPT = "<script>(function(){var d=document.documentElement;function a(){var m=null;try{m=localStorage.getItem('raillink-theme')}catch(e){}" +
    "if(m!=='light'&&m!=='dark'&&m!=='auto')m='dark';var t=m;if(m==='auto'){var s=false;try{s=matchMedia('(prefers-color-scheme: dark)').matches}catch(e){}t=s?'dark':'light'}" +
    "d.setAttribute('data-theme',t)}a();try{matchMedia('(prefers-color-scheme: dark)').addEventListener('change',a)}catch(e){}" +
    "addEventListener('storage',function(e){if(!e||e.key==null||e.key==='raillink-theme')a()})})();<\/script>";

function page(title, bodyHtml) {
    return "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
        "<meta name=\"robots\" content=\"noindex\"><meta name=\"referrer\" content=\"no-referrer\"><title>" + title + "</title>" + PAGE_THEME_SCRIPT + "<style>" + PAGE_STYLE + "</style></head><body><main>" +
        bodyHtml + "</main></body></html>";
}

// The invite landing page. It does not redeem on GET (link previews and scanners fetch URLs), only on the button.
function invitePage(token, inv) {
    if (!inv) {
        return page("RailLink invite", "<h1>This link does not work</h1><p>It was already used, was revoked, expired, or RailLink was restarted. Ask for a new link.</p>");
    }
    const what = inv.kind === "full" ? "full control (you can run train commands)" : "view only";
    return page("RailLink invite", "<h1>RailLink map</h1><p>You were invited with <strong>" + what + "</strong>. This link works once.</p>" +
        "<form method=\"post\" action=\"/invite/redeem\"><input type=\"hidden\" name=\"token\" value=\"" + token + "\"><button type=\"submit\">Open the map</button></form>");
}

function noAccessPage() {
    return page("RailLink", "<h1>Invite needed</h1><p>Ask the host for a new invite link. Shared access ends when the host restarts RailLink, restarts the game or reloads the world, or resets shared access.</p>");
}

module.exports = { createShare: createShare, invitePage: invitePage, noAccessPage: noAccessPage, httpError: httpError, isLoopbackAddr: isLoopbackAddr };
