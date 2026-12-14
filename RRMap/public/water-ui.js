// XZX-47: "Fill water" for a loco, next to the Boiler water bar in the loco popup. Anthony's one approved cheat:
// sends fill_water {id}; RRWorld (host only, under 0.5 mph) sets the boiler and tender water to their max and acks
// "filled boiler X -> Y of M (...); tender ...". Two clicks: the first asks for confirmation (5 s), the second sends.
// Only for the local page or a full-control link, while this process hosts a loaded world on the new RRWorld build.
// Pure helpers plus a small DOM builder; the state lives here (keyed by loco id), so the supplies box can be
// rebuilt on every world.json without losing the confirmation or the result.
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory();
    else root.RailWater = factory();
})(typeof self !== "undefined" ? self : this, function () {
    "use strict";
    var MAX_MS = 0.2235;          // 0.5 mph in m/s (RRWorld refuses at this speed or more)
    var MPH = 2.23694;
    var CONFIRM_MS = 5000;
    var state = {};               // id -> { stage: "idle"|"confirm"|"busy", until, result, ok }
    var views = {};               // id -> latest DOM { btn, why, result }

    // ctx: { features, canCommand, canControl, hasTender }  -> "" when allowed, else why not
    function fillWhy(item, ctx) {
        ctx = ctx || {};
        if (!item || !item.loco) return "Fill water is for locomotives.";
        if (!ctx.features || ctx.features.fill_water !== true) return "Restart the game onto the new RRWorld build to use Fill water.";
        if (!ctx.canCommand) return "Fill water works when this process is the host in a loaded world.";
        if (!ctx.canControl) return "View-only link: Fill water needs a full-control link.";
        var v = Math.abs(Number(ctx.speed != null ? ctx.speed : item.speed) || 0);
        if (v >= MAX_MS) return "Stop the loco first (under 0.5 mph; now " + (v * MPH).toFixed(1) + " mph).";
        var b = item.boiler || {};
        if (!(Number(b.water_max) > 0) && !ctx.hasTender) return "This loco has no boiler or tender water.";
        return "";
    }
    function resultText(ev) {
        if (!ev) return "No answer from the game yet. Check the game is running and you are the host.";
        var m = String(ev.msg || "").replace(/->/g, "\u2192");
        if (ev.ok) return m.replace(/^filled /, "Filled ");
        return "Not filled: " + m;
    }
    function buildArgs(id) {
        if (!id) return { error: "no locomotive" };
        return { args: { id: String(id) } };
    }
    function stateOf(id) {
        var s = state[id];
        if (!s) s = state[id] = { stage: "idle", until: 0, result: "", ok: null };
        if (s.stage === "confirm" && Date.now() > s.until) s.stage = "idle";
        return s;
    }
    function paint(id, why) {
        var v = views[id];
        if (!v) return;
        var s = stateOf(id);
        v.btn.textContent = s.stage === "busy" ? "Filling\u2026" : (s.stage === "confirm" ? "Click again to fill to the top" : "Fill water");
        v.btn.className = "fill-water-btn" + (s.stage === "confirm" ? " confirm" : "");
        v.btn.disabled = !!why || s.stage === "busy";
        v.btn.title = why || "Sets the boiler and tender water to full (cheat, host only, loco stopped).";
        v.why.textContent = why || "";
        v.why.hidden = !why;
        v.result.textContent = s.result || "";
        v.result.hidden = !s.result;
        v.result.className = "note small fill-water-result" + (s.ok === false ? " bad" : "");
    }
    // el: the supplies box. host: { document, sendCommand(cmd, args, opts), ctx() -> fillWhy ctx }
    function addFillButton(el, item, host) {
        var doc = host.document || (typeof document !== "undefined" ? document : null);
        var wrap = doc.createElement("div");
        wrap.className = "fill-water";
        var btn = doc.createElement("button");
        btn.type = "button";
        var why = doc.createElement("p");
        why.className = "note small";
        var result = doc.createElement("p");
        result.className = "note small fill-water-result";
        wrap.appendChild(btn);
        wrap.appendChild(why);
        wrap.appendChild(result);
        el.appendChild(wrap);
        var id = item.id;
        views[id] = { btn: btn, why: why, result: result };
        function currentWhy() { return fillWhy(item, host.ctx()); }
        btn.addEventListener("click", function () {
            var s = stateOf(id);
            var w = currentWhy();
            if (w || s.stage === "busy") { paint(id, w); return; }
            if (s.stage !== "confirm") {
                s.stage = "confirm";
                s.until = Date.now() + CONFIRM_MS;
                s.result = "";
                paint(id, w);
                if (host.later) host.later(function () { paint(id, currentWhy()); }, CONFIRM_MS + 50);
                return;
            }
            var built = buildArgs(id);
            s.stage = "busy";
            s.result = "Sending fill_water\u2026";
            s.ok = null;
            paint(id, w);
            function done(ev) {
                s.stage = "idle";
                s.result = resultText(ev);
                s.ok = ev ? !!ev.ok : false;
                paint(id, currentWhy());
            }
            var p = host.sendCommand("fill_water", built.args, { timeoutMs: 6000, onAck: done });
            if (p && p.then) {
                p.then(function (reply) { if (reply === null && s.stage === "busy") done({ ok: false, msg: "not sent" }); })
                    .catch(function () { done({ ok: false, msg: "map server not answering" }); });
            }
        });
        paint(id, currentWhy());
        return wrap;
    }
    function _reset() { state = {}; views = {}; }
    return { MAX_MS: MAX_MS, fillWhy: fillWhy, resultText: resultText, buildArgs: buildArgs, addFillButton: addFillButton, _reset: _reset };
});
