"""XZX-39 tests: several trains on cruise control / auto-stop at once (autopilot.lua sessions keyed by lead loco),
with MU sync (mu.lua) still running on trains no autopilot drives. Rig: multi_sim.lua (separate trains, each its
own body), lupa's Lua 5.4 (the UE4SS Lua version).
Usage: python3 test_multi.py [scripts_dir]   (default ../Scripts)"""
import sys, os, json
try:
    from lupa.lua54 import LuaRuntime
except ImportError:
    from lupa import LuaRuntime
HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "Scripts")) + "/"
fails = 0
def check(name, ok, extra=""):
    global fails
    print(("PASS " if ok else "FAIL ") + name + (" " + extra if extra else ""))
    if not ok: fails += 1

def lua_lit(v):
    if isinstance(v, dict): return "{" + ",".join("%s=%s" % (k, lua_lit(x)) for k, x in v.items()) + "}"
    if isinstance(v, (list, tuple)): return "{" + ",".join(lua_lit(x) for x in v) + "}"
    if isinstance(v, bool): return "true" if v else "false"
    if isinstance(v, str): return '"%s"' % v
    if v is None: return "nil"
    return repr(v)

def rig(trains, config=None):
    L = LuaRuntime(unpack_returned_tuples=True)
    mk = L.eval('dofile("%s/multi_sim.lua")' % HERE)
    sc = {"trains": trains}
    if config: sc["config"] = config
    return L, mk(SCRIPTS, L.eval("(" + lua_lit(sc) + ")"))

def cmd(L, r, args): return r.ap.command(L.eval("(" + lua_lit(args) + ")"))
def car(r, k, i): return r.car(k, i)
def tlist(t): return [t[i] for i in range(1, len(t) + 1)] if t else []

# Train A: 2 locos nose-to-tail + 6 cars. Train B: 1 loco + 4 cars. Train C: 2 locos (no autopilot, MU sync).
def three():
    A = {"cars": [dict(loco=True), dict(loco=True)] + [{}] * 6, "train_kg": 450000}
    B = {"cars": [dict(loco=True)] + [{}] * 4, "train_kg": 250000}
    C = {"cars": [dict(loco=True), {}, {}, dict(loco=True, flip=True)], "train_kg": 200000}
    L, r = rig([A, B, C])
    for k in (1, 2, 3): car(r, k, 1).rev = 0.6
    r.graph(); r.step()
    return L, r

def route(r, k, length_m):
    """Straight route along train k's line: starts 200 m behind its head; stop_cm puts the head length_m ahead."""
    T = r.trains[k]
    x0 = T.s - 20000
    pts = [[round(x0 + j * (length_m * 100 + 20000) / 20), T.y, 0] for j in range(21)]
    return pts, 20000 + length_m * 100

def engage_ab(L, r, b_len=600, a_ms=8, b_ms=6):
    okA, mA = cmd(L, r, {"action": "engage", "id": r.id(1, 1), "mode": "cruise", "target_ms": a_ms})
    pts, stop = route(r, 2, b_len)
    okB, mB = cmd(L, r, {"action": "engage", "id": r.id(2, 1), "mode": "auto_stop", "target_ms": b_ms, "points": pts,
                         "stop_cm": stop, "tol_cm": 300})
    return okA, mA, okB, mB

# ================================================================ 1. two trains at once: cruise + auto-stop
L, r = three()
b0 = r.trains[2].s
okA, mA, okB, mB = engage_ab(L, r)
check("train A cruise engages: " + str(mA), okA and "2 locos" in mA)
check("train B auto-stop engages while A runs: " + str(mB), okB)
check("two sessions: count 2, active", r.ap.count() == 2 and r.ap.active())
check("status by id: A and B each show their own mode",
      r.ap.status(r.id(1, 1)).mode == "cruise" and r.ap.status(r.id(2, 1)).mode == "auto_stop")
check("status by A's helper id finds A's session", r.ap.status(r.id(1, 2)).id == r.id(1, 1))
check("status for train C: off", not r.ap.status(r.id(3, 1)).active)
seen_both = {"A": False, "B": False}
def watch(t):
    a, b = r.ap.status(r.id(1, 1)), r.ap.status(r.id(2, 1))
    if a.active and b.active and t > 20: seen_both["A"] = True
r.run(200, watch)
a, b = r.ap.status(r.id(1, 1)), r.ap.status(r.id(2, 1))
check("both trains drive at the same time (both engaged past 20 s)", seen_both["A"])
check("train A still cruising at 8 +/- 0.5 m/s while B finished", a.active and abs(r.trains[1].v - 8) <= 0.5, "%.2f m/s" % r.trains[1].v)
missB = r.trains[2].s - b0 - 60000
check("train B arrived (auto-stop) within 3 m", (not b.active) and b.phase == "arrived" and abs(missB) <= 300, "%s miss %.1f m" % (b.phase, missB / 100))
check("train B's lever writes went to B only (C never written by the autopilot)", car(r, 3, 1).writes == 0 and car(r, 3, 4).writes <= 1)
check("A's helper got the same regulator as A's lead", abs(car(r, 1, 1).reg - car(r, 1, 2).reg) < 0.011)

# ---- MU still syncs train C while A and B are on autopilot
w2 = car(r, 3, 4).writes
car(r, 3, 1).reg = 0.4; r.step()
check("MU syncs train C (not on autopilot) while A is on autopilot: C helper regulator 0.40", abs(car(r, 3, 4).reg - 0.4) < 0.01, "%.2f" % car(r, 3, 4).reg)
car(r, 3, 1).reg = 0.0; r.step()
check("MU never writes A's locos while A is on autopilot", r.mu.consist_of(r.id(1, 1)) is not None and r.ap.drives(r.id(1, 2)))

# ---- world.json autopilots block (what export.lua writes) and the mu block marks only A as driven
def encode(L, r, what):
    return L.execute('''
        local r, dir, what = ...
        local ipc = dofile(dir .. "ipc.lua")(r.config, r.util)
        if what == "list" then return ipc.encode(r.ap.list_omap()) end
        if what == "one" then return ipc.encode(r.ap.status_omap()) end
        return ipc.encode(r.mu.status_omap())
    ''', r, SCRIPTS, what)
js = json.loads(encode(L, r, "list"))
ids = [e["id"] for e in js]
check("autopilots block: A active + B's recent end (arrived, with its reason)",
      len(js) == 2 and js[0]["active"] is True and js[1]["phase"] == "arrived" and js[1]["reason"] != "", json.dumps(js)[:200])
check("autopilots block: entries keyed by lead id", ids == [r.id(1, 1), r.id(2, 1)], str(ids))
check("autopilots block: A lists its helper", js[0].get("loco_count") == 2 and js[0]["helpers"][0]["id"] == r.id(1, 2))
one = json.loads(encode(L, r, "one"))
check("single autopilot block (older maps): the engaged train", one["active"] is True and one["id"] == r.id(1, 1))
mj = json.loads(encode(L, r, "mu"))
drv = sorted((c["locos"][0]["id"], c["driven"]) for c in mj["consists"])
check("mu block: A driven, C not", dict(drv).get(r.id(1, 1)) is True and dict(drv).get(r.id(3, 1)) is False, str(drv))

# ================================================================ 2. override on A stops only A; B completes auto-stop
L, r = three()
okA, mA, okB, mB = engage_ab(L, r, b_len=700)
r.run(30)
car(r, 1, 1).reg = 0.95   # the player grabs A's regulator
r.run(1)
a, b = r.ap.status(r.id(1, 1)), r.ap.status(r.id(2, 1))
check("manual override on A stops A", not a.active and "manual override" in str(a.reason), str(a.reason))
check("B keeps driving after A's override", b.active and b.mode == "auto_stop")
r.run(220)
b = r.ap.status(r.id(2, 1))
check("B completes its auto-stop", b.phase == "arrived", "%s %s" % (b.phase, b.reason))
check("A's override did not write A's levers (regulator stays at 0.95)", abs(car(r, 1, 1).reg - 0.95) < 0.01)
check("ticks stop once nothing is engaged", not r.ap.active())

# ---- derail on B stops only B
L, r = three()
engage_ab(L, r, b_len=900)
r.run(20)
car(r, 2, 1).roll = 35
r.run(1)
a, b = r.ap.status(r.id(1, 1)), r.ap.status(r.id(2, 1))
check("derail (tilt) on B stops B", not b.active and "derailed" in str(b.reason), str(b.reason))
check("A keeps cruising after B derails", a.active and a.mode == "cruise")

# ---- a Lua error on one train stops only that one
L, r = three()
engage_ab(L, r, b_len=900)
r.run(5)
bad = car(r, 2, 1)
L.eval("""function(util, bad)
    local alive = util.alive
    util.alive = function(o)
        if o == bad and debug.traceback():find("autopilot.lua", 1, true) then error("boom") end
        return alive(o)
    end
end""")(r.util, bad.car)
r.run(2)
a, b = r.ap.status(r.id(1, 1)), r.ap.status(r.id(2, 1))
check("an error on B's tick stops B only", (not b.active) and a.active, "B: %s / A: %s" % (b.reason, a.phase))

# ================================================================ 3. engaging on A's helper replaces A's slot only
L, r = three()
engage_ab(L, r, b_len=900)
r.run(20)
b_since = r.ap.status(r.id(2, 1)).since
regA = car(r, 1, 1).reg
ok, msg = cmd(L, r, {"action": "engage", "id": r.id(1, 2), "mode": "cruise", "target_ms": 5})
check("engage on A's helper loco: ok " + str(msg), ok)
check("still 2 sessions (A replaced, not added)", r.ap.count() == 2, str(r.ap.count()))
sA = r.ap.status(r.id(1, 1))
check("A's train now led by the helper loco at 5 m/s", sA.active and sA.id == r.id(1, 2) and abs(sA.target_ms - 5) < 0.01, "%s %s" % (sA.id, sA.target_ms))
check("B untouched by A's re-engage (same since, still active)", r.ap.status(r.id(2, 1)).active and r.ap.status(r.id(2, 1)).since == b_since)
check("the replaced session wrote nothing (no regulator jump on A)", abs(car(r, 1, 1).reg - regA) < 0.001)
okacks = [x for x in tlist(r.acks) if "replaced" in str(x.msg)]
check("the replaced session is reported as replaced", len(okacks) == 1, str([x.msg for x in tlist(r.acks)])[:200])
r.run(60)
check("no false manual override after the replacement", r.ap.status(r.id(1, 1)).active, str(r.ap.status(r.id(1, 1)).reason))
check("A slows toward 5 m/s under the new session", abs(r.trains[1].v - 5) < 0.8, "%.2f" % r.trains[1].v)

# ---- re-engage the same lead: replaces its own slot
ok, msg = cmd(L, r, {"action": "engage", "id": r.id(1, 2), "mode": "cruise", "target_ms": 6})
r.run(10)
check("re-engage on the same lead: one session for A, no override", r.ap.count() == 2 and r.ap.status(r.id(1, 1)).active and abs(r.ap.status(r.id(1, 1)).target_ms - 6) < 0.01)

# ================================================================ 4. disengage one vs all
ok, msg = cmd(L, r, {"action": "disengage"})
check("disengage without an id while 2 trains run: refused", not ok and "2 trains" in msg, msg)
ok, msg = cmd(L, r, {"action": "disengage", "id": r.id(3, 1)})
check("disengage with a loco of a train not on autopilot: refused, nothing stopped", not ok and r.ap.count() == 2, msg)
ok, msg = cmd(L, r, {"action": "disengage", "id": r.id(2, 1)})
check("disengage B by id: only B stops", ok and not r.ap.status(r.id(2, 1)).active and r.ap.status(r.id(1, 1)).active, msg)
check("B's regulator closed on disengage", car(r, 2, 1).reg <= 0.001)
engage_ab(L, r, b_len=900)
r.run(5)
check("two trains again", r.ap.count() == 2)
ok, msg = cmd(L, r, {"action": "disengage", "all": True})
check("disengage all: every train stops", ok and r.ap.count() == 0 and not r.ap.active(), msg)
check("disengage all closes every driven regulator", all(car(r, k, i).reg <= 0.001 for k, i in ((1, 1), (1, 2), (2, 1))))
engage_ab(L, r, b_len=900)
ok, msg = cmd(L, r, {"action": "disengage", "id": "all"})
check('disengage id "all" works too', ok and r.ap.count() == 0, msg)
ok, msg = cmd(L, r, {"action": "disengage", "all": True})
check("disengage all with nothing engaged: ok, nothing to do", ok and "not engaged" in msg, msg)
cmd(L, r, {"action": "engage", "id": r.id(2, 1), "mode": "cruise", "target_ms": 4})
ok, msg = cmd(L, r, {"action": "disengage"})
check("disengage without an id with one train: stops it (old maps)", ok and r.ap.count() == 0, msg)

# ---- the per-train cap
L, r = rig([{"cars": [dict(loco=True)]} for _ in range(4)], {"autopilot_max_trains": 3})
for k in range(1, 5): car(r, k, 1).rev = 0.6
r.graph()
res = [cmd(L, r, {"action": "engage", "id": r.id(k, 1), "mode": "cruise", "target_ms": 4})[0] for k in range(1, 5)]
check("autopilot_max_trains caps new trains (3 of 4)", res == [True, True, True, False], str(res))
check("re-engaging a train at the cap still works (replaces its slot)", cmd(L, r, {"action": "engage", "id": r.id(2, 1), "mode": "cruise", "target_ms": 5})[0])
r.ap.reset("world loaded")
check("reset drops every session without writes", r.ap.count() == 0)

print("\nALL PASS" if fails == 0 else "\n%d FAILED" % fails)
sys.exit(1 if fails else 0)
