// XZX-53: where the RRWorld bridge files are.
// The bridge folder is %APPDATA%\RailLink (was %APPDATA%\RROxBridge). While the game still runs the old
// RRWorld (before the game is restarted onto this build) it keeps writing %APPDATA%\RROxBridge, so the map
// server, the hub and RailLink.exe use whichever of the two folders has the newest world.json:
//   - RRMAP_BRIDGE set: that folder only (tests, custom setups), as before.
//   - new folder has no world.json and the old one has: the old folder.
//   - old folder's world.json is newer than the new folder's: the old folder.
//   - otherwise (new is newest, equal, or neither has world.json): the new folder.
// Reads and command writes both go through current(), so commands land in the folder the running RRWorld reads.
// Node built-ins only.
"use strict";
const fs = require("fs");
const path = require("path");

const NEW_NAME = "RailLink";
const OLD_NAME = "RROxBridge";

function appData() { return process.env.APPDATA || "."; }
function newDir() { return path.join(appData(), NEW_NAME); }
function oldDir() { return path.join(appData(), OLD_NAME); }

function mtime(file) {
    try { return fs.statSync(file).mtimeMs; } catch (e) { return null; }
}

// Pure choice from the two world.json mtimes (ms, or null when missing).
function pick(newDirPath, oldDirPath, newM, oldM) {
    if (newM == null && oldM == null) return { dir: newDirPath, which: "new" };
    if (newM == null) return { dir: oldDirPath, which: "old" };
    if (oldM == null) return { dir: newDirPath, which: "new" };
    if (oldM > newM) return { dir: oldDirPath, which: "old" };
    return { dir: newDirPath, which: "new" };
}

function choose() {
    if (process.env.RRMAP_BRIDGE) return { dir: process.env.RRMAP_BRIDGE, which: "override" };
    const n = newDir(), o = oldDir();
    const c = pick(n, o, mtime(path.join(n, "world.json")), mtime(path.join(o, "world.json")));
    c.new_dir = n;
    c.old_dir = o;
    return c;
}

function current() { return choose().dir; }

module.exports = { choose, current, pick, newDir, oldDir, NEW_NAME, OLD_NAME };
