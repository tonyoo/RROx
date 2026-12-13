// XZX-37: multi-loco (MU) sync, map side. Pure logic, no DOM (node tests load this file directly).
// The game (RRWorld mu.lua) finds every train with 2+ locos from the coupler links and reports them in world.mu:
//   { allowed, default, consists: [ { enabled, driven, count, locos: [ { id, facing } ] } ] }
// facing is +1 / -1 relative to the first loco of the list (the coupler chain order); a loco whose facing differs
// from the selected one runs with its reverser inverted ("#2 inverted").
(function (root) {
    "use strict";

    function up(id) { return id == null ? "" : String(id).toUpperCase(); }

    // The MU train of loco `id`, or null: { enabled, driven, count, locos, index (0-based), me }
    function consistFor(world, id) {
        var mu = world && world.mu;
        if (!mu || !Array.isArray(mu.consists) || id == null) return null;
        var want = up(id);
        for (var i = 0; i < mu.consists.length; i++) {
            var c = mu.consists[i];
            var locos = (c && c.locos) || [];
            for (var k = 0; k < locos.length; k++) {
                if (up(locos[k].id) === want) {
                    return { enabled: c.enabled !== false, driven: !!c.driven, count: c.count || locos.length,
                        locos: locos, index: k, me: locos[k] };
                }
            }
        }
        return null;
    }

    // The other locos, numbered in chain order (#1 = first in the chain), with facing relative to `id`.
    //   labelOf(id) -> display name or "" (optional)
    function helpers(c, labelOf) {
        if (!c) return [];
        var mine = Number(c.me.facing) < 0 ? -1 : 1;
        var out = [];
        c.locos.forEach(function (l, i) {
            if (i === c.index) return;
            var rel = (Number(l.facing) < 0 ? -1 : 1) * mine;
            var name = labelOf ? labelOf(l.id) || "" : "";
            out.push({ id: l.id, n: i + 1, rel: rel, inverted: rel < 0,
                text: "#" + (i + 1) + (name ? " " + name : "") + (rel < 0 ? " inverted" : "") });
        });
        return out;
    }

    // One-line status for the badge.
    function statusFor(c) {
        if (!c) return { text: "", cls: "off", show: false };
        var n = c.count + " locos";
        if (c.driven) return { text: "MU synced (" + n + ") \u00b7 autopilot driving all", cls: "on", show: true };
        if (c.enabled) return { text: "MU synced (" + n + ")", cls: "on", show: true };
        return { text: "MU off (" + n + ", independent controls)", cls: "off", show: true };
    }

    // The note under the badge: who follows, who runs inverted.
    function noteFor(c, labelOf) {
        var hs = helpers(c, labelOf);
        if (!hs.length) return "";
        var inv = hs.filter(function (h) { return h.inverted; }).length;
        var head = c.enabled ? "Regulator, brake and reverser follow on " : "Not synced: ";
        var tail = inv && c.enabled ? " (inverted = coupled the other way round; its reverser runs opposite)" : "";
        return head + hs.map(function (h) { return h.text; }).join(", ") + "." + tail;
    }

    // Why the toggle is off ("" = usable). role: { local, role }, features: world.features
    function whyNot(role, canCommand, features) {
        if (!(role && (role.local || role.role === "full"))) return "View-only link: MU sync can be switched from a full-control link.";
        if (!canCommand) return "MU sync can be switched while you host a loaded world.";
        if (!features || features.mu_sync !== true) return "MU sync needs the XZX-37 RRWorld build (restart the game to load it).";
        return "";
    }

    function buildToggle(id, enabled) {
        if (id == null || id === "") return { error: "no loco" };
        return { cmd: "mu_sync", args: { id: String(id), enabled: !!enabled } };
    }

    var api = { consistFor: consistFor, helpers: helpers, statusFor: statusFor, noteFor: noteFor, whyNot: whyNot,
        buildToggle: buildToggle };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    if (root) root.RailMU = api;
})(typeof window !== "undefined" ? window : null);
