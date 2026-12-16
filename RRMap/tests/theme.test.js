// XZX-55: theme persistence logic (public/theme.js). node RRMap/tests/theme.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

function fakeStorage(init) {
    const m = new Map(Object.entries(init || {}));
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(k, String(v)); },
        removeItem: (k) => { m.delete(k); },
        dump: () => Object.fromEntries(m),
    };
}

// Fresh copy of theme.js against a fake window (no document: the node path).
function load(storage, systemDark) {
    const file = path.join(__dirname, "..", "public", "theme.js");
    delete require.cache[require.resolve(file)];
    const hadWindow = "window" in global;
    const listeners = {};
    global.window = {
        localStorage: storage,
        matchMedia: () => ({ matches: !!systemDark, addEventListener: (n, f) => { listeners.mq = f; } }),
        addEventListener: (n, f) => { listeners[n] = f; },
    };
    try {
        return { T: require(file), listeners };
    } finally {
        if (!hadWindow) delete global.window;
    }
}

test("mode names are normalised; unknown or missing falls back to dark (today's look)", () => {
    const { T } = load(fakeStorage());
    assert.deepStrictEqual(T.MODES, ["light", "dark", "auto"]);
    assert.strictEqual(T.normalizeMode("light"), "light");
    assert.strictEqual(T.normalizeMode("DARK"), "dark");
    assert.strictEqual(T.normalizeMode("auto"), "auto");
    assert.strictEqual(T.normalizeMode("blue"), "dark");
    assert.strictEqual(T.normalizeMode(null), "dark");
    assert.strictEqual(T.DEFAULT_MODE, "dark");
});

test("auto follows the system, light and dark ignore it", () => {
    const { T } = load(fakeStorage());
    assert.strictEqual(T.resolve("auto", true), "dark");
    assert.strictEqual(T.resolve("auto", false), "light");
    assert.strictEqual(T.resolve("light", true), "light");
    assert.strictEqual(T.resolve("dark", false), "dark");
});

test("choice is saved in localStorage raillink-theme and read back", () => {
    const s = fakeStorage();
    const { T } = load(s, false);
    assert.strictEqual(T.readMode(), "dark");
    T.setMode("light");
    assert.strictEqual(s.getItem("raillink-theme"), "light");
    assert.strictEqual(T.state.theme, "light");
    T.setMode("auto");
    assert.strictEqual(T.state.mode, "auto");
    assert.strictEqual(T.state.theme, "light");
    const again = load(s, true).T;
    assert.strictEqual(again.readMode(), "auto");
    again.apply();
    assert.strictEqual(again.state.theme, "dark");
    T.setMode("nonsense");
    assert.strictEqual(s.getItem("raillink-theme"), "dark");
});

test("dim: 0 while no theme was ever picked, 55 % once Dark is picked, saved value wins, clamped 0-90", () => {
    const s = fakeStorage();
    const { T } = load(s);
    assert.strictEqual(T.readDim(), 0);
    assert.strictEqual(T.dimAlpha(), 0);
    T.setMode("dark");
    assert.strictEqual(T.readDim(), 55);
    assert.strictEqual(T.dimAlpha(), 0.55);
    T.setDim(30);
    assert.strictEqual(s.getItem("raillink-theme-dim"), "30");
    assert.strictEqual(T.dimAlpha(), 0.3);
    T.setDim(500);
    assert.strictEqual(T.readDim(), 90);
    T.setDim(-4);
    assert.strictEqual(T.readDim(), 0);
    T.setDim("abc");
    assert.strictEqual(T.readDim(), 0);
    T.setMode("light");
    T.setDim(70);
    assert.strictEqual(T.dimAlpha(), 0, "light never dims the background");
    assert.strictEqual(T.readDim(), 70, "the dim setting is kept for when dark comes back");
    assert.strictEqual(T.normalizeDim("42.6", 55), 43);
});

test("storage errors (private mode) do not throw", () => {
    const bad = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
    const { T } = load(bad);
    assert.strictEqual(T.readMode(), "dark");
    assert.doesNotThrow(() => T.setMode("light"));
    assert.doesNotThrow(() => T.setDim(20));
});
