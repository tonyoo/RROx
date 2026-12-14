// XZX-48: curve speed limits for the autopilot (pure logic, no DOM). Used by route-ui.js / dispatch.js /
// autopilot.js (window.RailCurve) and the Node tests.
// Curvature comes from the heading of the track itself (the Hermite tangent of each piece), not from the positions:
// the snapshot's joints can be up to ~4 m apart (route.test.js "joint mismatch") and a positional circumradius
// would see every such joint as a sharp kink. Heading at each sample is unwrapped along the path; at a joint
// between two pieces, a small tangent mismatch (under JOINT_TOL) is treated as noise and dropped. Radius at a
// sample = window length / heading change over that window (a 20 m window, +/- 10 m), which smooths out joint
// noise and short wiggles. Segments with a radius under SEND_MAX_CM are sent to RRWorld (distance along the
// route -> radius); RRWorld turns radius into a speed with its own config (v = sqrt(a_lat x R), floor, R max).
(function (root) {
    "use strict";
    var DEF = {
        step: 500,              // sample spacing (cm), the same as route.js gradeProfile so profile d values match
        half: 1000,             // half window (cm): heading change over [d - half, d + half]
        jointTolDeg: 8,         // tangent mismatch at a joint under this is noise (dropped)
        aLat: 1.0,              // m/s^2 (RRWorld default autopilot_curve_lat_accel)
        rMaxCm: 30000,          // only curves sharper than this are limited (RRWorld default autopilot_curve_radius_max 300 m)
        floorMs: 2.2352,        // 5 mph (RRWorld default autopilot_curve_min_ms)
        sendMaxCm: 60000,       // segments up to this radius are sent (RRWorld applies its own radius max)
        maxSegs: 150
    };
    var MPH_PER_MS = 2.2369363;
    function o(opts) { var r = {}, k; for (k in DEF) r[k] = DEF[k]; for (k in (opts || {})) if (opts[k] != null) r[k] = opts[k]; return r; }
    function wrap(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
    function R() { return root && root.RailRoute ? root.RailRoute : (typeof require === "function" ? require("./route.js") : null); }

    // Heading (rad, world x/y) of a piece's curve at t, in the direction of travel (ta -> tb).
    function headingAt(geo, t, fwd) {
        var g = geo.g, t2 = t * t;
        var dx = (6 * t2 - 6 * t) * g.p0.x + (3 * t2 - 4 * t + 1) * g.m0.x + (-6 * t2 + 6 * t) * g.p1.x + (3 * t2 - 2 * t) * g.m1.x;
        var dy = (6 * t2 - 6 * t) * g.p0.y + (3 * t2 - 4 * t + 1) * g.m0.y + (-6 * t2 + 6 * t) * g.p1.y + (3 * t2 - 2 * t) * g.m1.y;
        if (Math.abs(dx) + Math.abs(dy) < 1e-9) return null;
        var h = Math.atan2(dy, dx);
        return fwd ? h : wrap(h + Math.PI);
    }

    // Samples along a path (route.js findPath / walkFrom segments) every opts.step cm, exactly like gradeProfile
    // (same t schedule and the same 2-D distance d), each with the unwrapped heading H (rad).
    // -> [{ d, x, y, z, seg, H, joint (true on the first sample after a joint) }]
    function samples(graph, path, opts) {
        var c = o(opts), RR = R();
        var pts = [], dAcc = 0, last = null, H = null, tol = c.jointTolDeg * Math.PI / 180;
        ((path && path.segments) || []).forEach(function (s, si) {
            var geo = graph.geoms[s.geom];
            var fwd = s.tb >= s.ta;
            var n = Math.max(1, Math.ceil(s.length / c.step));
            // a zero-length piece (route start / end exactly on a joint) has no direction: keep the heading
            var flat = !(s.length >= 1) || s.ta === s.tb;
            var h0 = flat ? null : headingAt(geo, s.ta, fwd);
            var lastRaw = pts.length ? pts[pts.length - 1].raw : null;
            var prevRaw = flat ? lastRaw : h0;
            if (H == null) { if (h0 != null) H = h0; }
            else if (h0 != null && lastRaw != null) {
                // joint: the new piece starts with its own tangent; a small mismatch is noise
                var dj = wrap(h0 - lastRaw);
                if (Math.abs(dj) > tol) H += dj;
            }
            var joint = pts.length > 0;
            for (var i = 0; i <= n; i++) {
                var t = s.ta + (s.tb - s.ta) * (i / n);
                var raw = flat ? null : headingAt(geo, t, fwd);
                if (raw != null && H == null) H = raw;
                if (raw != null && prevRaw != null) H += wrap(raw - prevRaw);
                if (raw != null) prevRaw = raw;
                if (i === 0 && last) continue;
                var p = RR.curveAt(geo.g, t);
                if (last) dAcc += Math.sqrt((p.x - last.x) * (p.x - last.x) + (p.y - last.y) * (p.y - last.y));
                pts.push({ d: dAcc, x: p.x, y: p.y, z: p.z, seg: si, H: H, raw: prevRaw, joint: joint && i === 1 });
                last = p;
            }
        });
        // leading samples on a zero-length piece take the first real heading
        var first = null, k;
        for (k = 0; k < pts.length && first == null; k++) first = pts[k].H;
        for (k = 0; k < pts.length && pts[k].H == null; k++) pts[k].H = first == null ? 0 : first;
        return pts;
    }
    // Heading at distance d (linear between samples), clamped to the ends.
    function Hat(pts, d, hint) {
        var i = hint || 0;
        if (d <= pts[0].d) return pts[0].H;
        if (d >= pts[pts.length - 1].d) return pts[pts.length - 1].H;
        while (i < pts.length - 2 && pts[i + 1].d < d) i++;
        while (i > 0 && pts[i].d > d) i--;
        var a = pts[i], b = pts[i + 1], L = b.d - a.d;
        return L > 0 ? a.H + (b.H - a.H) * (d - a.d) / L : a.H;
    }
    // Radius (cm) at every sample: window / |heading change over the window|; Infinity on straight track.
    function radii(pts, opts) {
        var c = o(opts);
        if (!pts.length) return pts;
        var L = pts[pts.length - 1].d, lo = 0, hi = 0;
        for (var i = 0; i < pts.length; i++) {
            var a = Math.max(0, pts[i].d - c.half), b = Math.min(L, pts[i].d + c.half);
            if (b - a < c.half) { pts[i].r = Infinity; continue; }   // path shorter than half a window
            while (lo < pts.length - 2 && pts[lo + 1].d < a) lo++;
            while (hi < pts.length - 2 && pts[hi + 1].d < b) hi++;
            var dh = Math.abs(Hat(pts, b, hi) - Hat(pts, a, lo));
            pts[i].r = dh > 1e-6 ? (b - a) / dh : Infinity;
        }
        return pts;
    }
    function vFor(rCm, opts) {
        var c = o(opts);
        if (!(rCm < c.rMaxCm)) return null;
        return Math.max(c.floorMs, Math.sqrt(c.aLat * rCm / 100));
    }
    // Runs of samples with radius under sendMaxCm, split where the speed bucket (1 m/s at a_lat 1) changes.
    // -> [{ a, b (cm along the path), r (smallest radius in the run, cm) }]
    function segments(pts, opts) {
        var c = o(opts), out = [], bucketW = 1;
        for (var pass = 0; pass < 6; pass++) {
            out = [];
            var cur = null;
            for (var i = 0; i < pts.length; i++) {
                var p = pts[i];
                var lim = p.r < c.sendMaxCm;
                var bk = lim ? Math.floor(Math.sqrt(p.r / 100) / bucketW) : null;
                if (cur && (!lim || bk !== cur.bk)) { out.push(cur); cur = null; }
                if (lim) {
                    var a = i ? (pts[i - 1].d + p.d) / 2 : p.d;
                    var b = i + 1 < pts.length ? (p.d + pts[i + 1].d) / 2 : p.d;
                    if (!cur) cur = { a: a, b: b, r: p.r, bk: bk };
                    else { cur.b = b; if (p.r < cur.r) cur.r = p.r; }
                }
            }
            if (cur) out.push(cur);
            if (out.length <= c.maxSegs) break;
            bucketW *= 2;
        }
        return out.map(function (s) { return { a: s.a, b: s.b, r: s.r }; });
    }
    // Everything for one path: samples with radius, the segments, and the sharpest radius.
    function profile(graph, path, opts) {
        var pts = radii(samples(graph, path, opts), opts);
        var segs = segments(pts, opts);
        var rMin = Infinity;
        segs.forEach(function (s) { if (s.r < rMin) rMin = s.r; });
        return { samples: pts, segments: segs, rMin: rMin, length: pts.length ? pts[pts.length - 1].d : 0 };
    }
    // Payload rows [[a_cm, b_cm, r_cm], ...] with a / b mapped through mapD (profile d -> along the sent polyline).
    function rows(segs, mapD) {
        var f = mapD || function (d) { return d; };
        return (segs || []).map(function (s) { return [Math.round(f(s.a)), Math.round(f(s.b)), Math.round(s.r)]; })
            .filter(function (r) { return r[1] > r[0]; });
    }
    // Limit text for a radius with the default (map-side) numbers: "Curve 50 m radius: 16 mph" style data.
    function limitMph(rCm, opts) { var v = vFor(rCm, opts); return v == null ? null : Math.round(v * MPH_PER_MS); }

    // The stretches a train would actually slow for (radius under rMaxCm), as sample index ranges for drawing.
    // -> [{ a, b, r, mph, i0, i1 }]
    function sharp(prof, opts) {
        var c = o(opts), pts = (prof && prof.samples) || [], out = [], i = 0;
        ((prof && prof.segments) || []).forEach(function (s) {
            if (!(s.r < c.rMaxCm)) return;
            while (i < pts.length - 1 && pts[i].d < s.a) i++;
            var i0 = Math.max(0, i - 1), j = i;
            while (j < pts.length - 1 && pts[j].d < s.b) j++;
            out.push({ a: s.a, b: s.b, r: s.r, mph: limitMph(s.r, opts), i0: i0, i1: j });
        });
        return out;
    }
    // "3 sharp curves (tightest 164 ft radius: 16 mph)" or "" (imperial, for the route panel)
    function summary(prof, opts) {
        var list = sharp(prof, opts);
        if (!list.length) return "";
        var rMin = Infinity;
        list.forEach(function (s) { if (s.r < rMin) rMin = s.r; });
        return list.length + " sharp curve" + (list.length === 1 ? "" : "s") + " (tightest " +
            Math.round(rMin / 30.48).toLocaleString("en-US") + " ft radius: " + limitMph(rMin, opts) + " mph)";
    }

    function hash(str) {
        var h = 5381;
        for (var i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
        return h.toString(36);
    }
    function nearestD(pts, x, y) {
        var best = Infinity, d = 0;
        for (var i = 0; i < pts.length; i++) {
            var q = pts[i], e = (q.x - x) * (q.x - x) + (q.y - y) * (q.y - y);
            if (e < best) { best = e; d = q.d; }
        }
        return { d: d, dist: Math.sqrt(best) };
    }
    // For a cruise with no route: the track around the loco both ways (switches as they are lined now), with its
    // sharp curves, as the "curve_ahead" command RRWorld drives by.
    //   o.graph, o.stateOf: route.js graph and switch states   o.loco: { x, y }   o.cars: the train's cars { x, y }
    //   o.reach: cm each way beyond the train (default 150000 = 1.5 km)   o.fit(pts, max): autopilot.js fitPoints
    //   o.maxPoints (default 300)
    // -> { args: { points, curve, ext, sig }, sig, path (ids hash, also the sig's first part), switches [{ id, state }],
    //      segments, length } or { error }
    function buildAhead(o) {
        var RR = R(), g = o && o.graph;
        if (!g || !RR) return { error: "no track data" };
        var loco = o.loco;
        if (!loco || loco.x == null || loco.y == null) return { error: "the loco has no position" };
        var spot = RR.snap(g, Number(loco.x), Number(loco.y), { maxDist: 1500, stateOf: o.stateOf });
        if (!spot) return { error: "the loco is not on known track" };
        var cars = (o.cars || []).filter(function (c) { return c && c.x != null && c.y != null; });
        var trainCm = 0;
        for (var k = 1; k < cars.length; k++) trainCm += Math.hypot(cars[k].x - cars[k - 1].x, cars[k].y - cars[k - 1].y);
        var reach = (o.reach || 150000) + trainCm;
        var fw = RR.walkFrom(g, spot, 1, reach, o.stateOf), bw = RR.walkFrom(g, spot, -1, reach, o.stateOf);
        var back = (bw.segments || []).slice().reverse().map(function (s) {
            return { spline: s.spline, id: s.id, kind: s.kind, geom: s.geom, ta: s.tb, tb: s.ta, length: s.length };
        });
        var segs = back.concat(fw.segments || []);
        var prof = profile(g, { segments: segs }, o.opts);
        var pts = prof.samples;
        if (pts.length < 2) return { error: "too little track around the loco" };
        var locoD = 0;
        for (var i = 0; i < pts.length; i++) if (pts[i].seg < back.length) locoD = pts[i].d;
        var maxPts = o.maxPoints || 300, fit = null, kd, ka, mapD, out = null;
        for (var tries = 0; tries < 6; tries++) {
            var rest = pts.map(function (p) { return { x: p.x, y: p.y, z: p.z || 0, d: p.d }; });
            fit = o.fit ? o.fit(rest, maxPts).points : rest;
            kd = []; ka = [];
            var acc = 0;
            fit.forEach(function (p, j) { if (j) acc += Math.hypot(p.x - fit[j - 1].x, p.y - fit[j - 1].y); kd.push(p.d); ka.push(acc); });
            mapD = (function (kd, ka) {
                return function (d) {
                    if (d <= kd[0]) return ka[0] - (kd[0] - d);
                    if (d >= kd[kd.length - 1]) return ka[ka.length - 1] + (d - kd[kd.length - 1]);
                    var lo = 0, hi = kd.length - 1;
                    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (kd[mid] <= d) lo = mid; else hi = mid; }
                    var span = kd[hi] - kd[lo];
                    return ka[lo] + (span > 0 ? (ka[hi] - ka[lo]) * (d - kd[lo]) / span : 0);
                };
            })(kd, ka);
            var dMin = locoD, dMax = locoD;
            cars.forEach(function (c) {
                var n = nearestD(pts, Number(c.x), Number(c.y));
                if (n.dist < 3000) { if (n.d < dMin) dMin = n.d; if (n.d > dMax) dMax = n.d; }
            });
            var la = mapD(locoD), half = o.carHalfCm || 700;
            var ids = (bw.ids || []).slice().reverse().concat(fw.ids || []).join(",");
            var path = hash(ids);
            var sig = path + "-" + hash(Math.round(loco.x / 5000) + "," + Math.round(loco.y / 5000));
            var args = {
                points: fit.map(function (p) { return [Math.round(p.x), Math.round(p.y), Math.round(p.z || 0)]; }),
                curve: rows(prof.segments, mapD),
                ext: [Math.round(mapD(dMin) - la - half), Math.round(mapD(dMax) - la + half)],
                sig: sig
            };
            // switches on the profile and their state now (a change means the path around the loco changed)
            var sw = [], seen = {};
            segs.forEach(function (sg) {
                if (sg.kind === "switch" && sg.id != null && !seen[sg.id]) { seen[sg.id] = true; sw.push({ id: sg.id, state: o.stateOf ? o.stateOf(sg.id) : null }); }
            });
            out = { args: args, sig: sig, path: path, switches: sw, segments: prof.segments, length: prof.length, bytes: JSON.stringify(args).length };
            if (out.bytes <= 14000) return out;
            maxPts = Math.max(20, Math.floor(maxPts * 0.7));
        }
        return out.bytes <= 15000 ? out : { error: "the curve profile is too big to send" };
    }

    var api = { DEF: DEF, samples: samples, radii: radii, segments: segments, profile: profile, rows: rows, vFor: vFor, limitMph: limitMph,
        headingAt: headingAt, wrap: wrap, sharp: sharp, summary: summary, buildAhead: buildAhead, MPH_PER_MS: MPH_PER_MS };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    if (root) root.RailCurve = api;
})(typeof window !== "undefined" ? window : null);
