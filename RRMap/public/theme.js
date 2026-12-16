// XZX-55: light / dark / auto theme for the map, the status page and the invite pages.
// The choice ("light", "dark" or "auto") is kept in localStorage "raillink-theme"; auto follows the
// system (prefers-color-scheme). Loaded in <head> before the stylesheets so the page never flashes
// the other theme. In dark mode the map background images are dimmed by a dark overlay drawn on the
// canvas right after the tiles ("raillink-theme-dim", 0-90 %, default 55).
(function (root) {
    "use strict";
    var KEY = "raillink-theme";
    var DIM_KEY = "raillink-theme-dim";
    var MODES = ["light", "dark", "auto"];
    // Nothing saved: keep today's look. The current map chrome is dark, so that is "dark" with no dimming;
    // "light" is the new light chrome. Picking Dark (or Auto on a dark system) dims the background by default.
    var DEFAULT_MODE = "dark";
    var DEFAULT_DIM_PICKED = 55;
    var MAX_DIM = 90;

    function normalizeMode(v) {
        v = typeof v === "string" ? v.toLowerCase() : "";
        return MODES.indexOf(v) >= 0 ? v : DEFAULT_MODE;
    }

    function normalizeDim(v, fallback) {
        if (v == null || v === "") return fallback;
        var n = Number(v);
        if (!isFinite(n)) return fallback;
        return Math.max(0, Math.min(MAX_DIM, Math.round(n)));
    }

    // mode -> "light" | "dark"
    function resolve(mode, systemDark) {
        mode = normalizeMode(mode);
        if (mode === "auto") return systemDark ? "dark" : "light";
        return mode;
    }

    function store() {
        try { return root.localStorage || null; } catch (e) { return null; }
    }

    function readMode() {
        var s = store();
        try { return normalizeMode(s && s.getItem(KEY)); } catch (e) { return DEFAULT_MODE; }
    }

    function savedRaw() {
        var s = store();
        try { return s ? s.getItem(KEY) : null; } catch (e) { return null; }
    }

    // Dim in percent. Saved value wins; otherwise 0 while nothing was ever picked (today's look),
    // and DEFAULT_DIM_PICKED once the user chose a theme.
    function readDim() {
        var s = store();
        var raw = null;
        try { raw = s ? s.getItem(DIM_KEY) : null; } catch (e) {}
        var picked = MODES.indexOf(String(savedRaw() || "").toLowerCase()) >= 0;
        return normalizeDim(raw, picked ? DEFAULT_DIM_PICKED : 0);
    }

    function systemDark() {
        try { return !!(root.matchMedia && root.matchMedia("(prefers-color-scheme: dark)").matches); } catch (e) { return false; }
    }

    var listeners = [];
    var state = { mode: DEFAULT_MODE, theme: "dark", dim: 0 };

    function apply() {
        state.mode = readMode();
        state.theme = resolve(state.mode, systemDark());
        state.dim = readDim();
        var el = root.document && root.document.documentElement;
        if (el) {
            el.setAttribute("data-theme", state.theme);
            el.setAttribute("data-theme-mode", state.mode);
            el.style.colorScheme = state.theme;
        }
        listeners.forEach(function (fn) { try { fn(state); } catch (e) {} });
        return state;
    }

    function setMode(mode) {
        mode = normalizeMode(mode);
        var s = store();
        try { if (s) s.setItem(KEY, mode); } catch (e) {}
        return apply();
    }

    function setDim(v) {
        var n = normalizeDim(v, readDim());
        var s = store();
        try { if (s) s.setItem(DIM_KEY, String(n)); } catch (e) {}
        return apply();
    }

    // Overlay alpha for the background images: only in the dark theme.
    function dimAlpha() {
        return state.theme === "dark" ? state.dim / 100 : 0;
    }

    function onChange(fn) { if (typeof fn === "function") listeners.push(fn); }

    var api = {
        KEY: KEY, DIM_KEY: DIM_KEY, MODES: MODES, DEFAULT_MODE: DEFAULT_MODE, MAX_DIM: MAX_DIM,
        DEFAULT_DIM_PICKED: DEFAULT_DIM_PICKED,
        normalizeMode: normalizeMode, normalizeDim: normalizeDim, resolve: resolve,
        readMode: readMode, readDim: readDim, setMode: setMode, setDim: setDim, apply: apply,
        dimAlpha: dimAlpha, onChange: onChange,
        get state() { return state; }
    };
    root.RRTheme = api;
    if (typeof module !== "undefined" && module.exports) module.exports = api;

    if (root.document) {
        apply();
        try {
            var mq = root.matchMedia && root.matchMedia("(prefers-color-scheme: dark)");
            if (mq) {
                var h = function () { if (readMode() === "auto") apply(); };
                if (mq.addEventListener) mq.addEventListener("change", h); else if (mq.addListener) mq.addListener(h);
            }
        } catch (e) {}
        // another tab changed the theme
        if (root.addEventListener) root.addEventListener("storage", function (e) {
            if (!e || e.key == null || e.key === KEY || e.key === DIM_KEY) apply();
        });
    }
})(typeof window !== "undefined" ? window : globalThis);
