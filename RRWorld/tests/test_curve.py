"""XZX-48 tests: slow down for sharp curves (curve.lua + autopilot.lua) on dispatch_sim.lua: trains on 2-D paths
with a circular arc, the curve rows sent like the map sends them ([a_cm, b_cm, r_cm] along the polyline).
Usage: python3 test_curve.py [scripts_dir]   (default ../Scripts)"""
import sys, os, json, math
try:
    from lupa.lua54 import LuaRuntime
except ImportError:
    from lupa import LuaRuntime
HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "Scripts")) + "/"
fails = 0
passes = 0
def check(name, ok, extra=""):
    global fails, passes
    print(("PASS " if ok else "FAIL ") + name + (" " + extra if extra else ""))
    if not ok: fails += 1
    else: passes += 1

def lua_lit(v):
    if isinstance(v, dict): return "{" + ",".join("%s=%s" % (k, lua_lit(x)) for k, x in v.items()) + "}"
    if isinstance(v, (list, tuple)): return "{" + ",".join(lua_lit(x) for x in v) + "}"
    if isinstance(v, bool): return "true" if v else "false"
    if isinstance(v, str): return '"%s"' % v
    if v is None: return "nil"
    return repr(v)

MPH = 2.2369363
# ---- geometry (cm): straight east, a left-hand arc of radius R through 90 degrees, straight north --------
def arc_path(R, pre=300000, post=200000, step=200):
    pts = [(0.0, 0.0)]
    x0 = pre
    pts.append((x0, 0.0))
    n = max(8, int(math.ceil(R * math.pi / 2 / step)))
    for i in range(1, n + 1):
        th = (math.pi / 2) * i / n
        pts.append((x0 + R * math.sin(th), R - R * math.cos(th)))
    xe, ye = pts[-1]
    pts.append((xe, ye + post))
    a = pre
    b = pre + R * math.pi / 2
    return pts, a, b

def rig(trains, switches=None, config=None, no_curve=False):
    L = LuaRuntime(unpack_returned_tuples=True)
    mk = L.eval('dofile("%s/dispatch_sim.lua")' % HERE)
    sc = {"trains": trains, "switches": switches or []}
    if config: sc["config"] = config
    if no_curve: sc["no_curve"] = True
    return L, mk(SCRIPTS, L.eval("(" + lua_lit(sc) + ")"))
def cmd(L, r, args): return r.ap.command(L.eval("(" + lua_lit(args) + ")"))
def train(path, start_cm, cars=5, **kw):
    d = dict(path=[list(p) for p in path], cars=cars, start_cm=start_cm, train_kg=300000)
    d.update(kw)
    return d
def pts3(path): return [[round(x), round(y), 0] for x, y in path]
def engage(L, r, k, mode, path, curve=None, ms=12, cars=5, stop_cm=None, extra=None):
    args = {"action": "engage", "id": r.id(k, 1), "mode": mode, "target_ms": ms, "points": pts3(path),
            "head_cm": 0, "train_cm": (cars - 1) * 1500}
    if curve is not None: args["curve"] = curve
    if mode == "auto_stop": args["stop_cm"] = stop_cm; args["tol_cm"] = 300
    if extra: args.update(extra)
    return cmd(L, r, args)
def st(r, k=1): return r.ap.status(r.id(k, 1))
def front(r, k=1): return r.head(k) + 700
def back(r, k=1): return r.tail(k) - 700

class Rec:
    def __init__(s, a, b):
        s.a, s.b = a, b
        s.entry_v = None; s.max_in = 0; s.min_in = 1e9; s.max_overlap = 0; s.states = set(); s.limit = None
        s.cleared_t = None; s.after_max = 0; s.phases = set(); s.caps = []
    def hook(s, r, k=1):
        def h(t):
            T = r.trains[k]
            v = T.v
            f, bk = front(r, k), back(r, k)
            stt = st(r, k)
            if stt.curve_state: s.states.add(stt.curve_state)
            if stt.curve_limit_ms is not None: s.limit = stt.curve_limit_ms
            if stt.phase: s.phases.add(stt.phase)
            if s.entry_v is None and f >= s.a: s.entry_v = v
            if f >= s.a and bk <= s.b:
                s.max_overlap = max(s.max_overlap, v)
                if f <= s.b: s.max_in = max(s.max_in, v); s.min_in = min(s.min_in, v)
            if bk > s.b:
                if s.cleared_t is None: s.cleared_t = t
                s.after_max = max(s.after_max, v)
        return h

# ================================================================ 1. curve speed for radius (curve.lua alone)
L0 = LuaRuntime(unpack_returned_tuples=True)
C = L0.eval('dofile("%scurve.lua")' % SCRIPTS)(L0.eval("{}"))
p = C.params()
sp = lambda r_m: C.speed_for(r_m * 100, p)
check("defaults: on, 1.0 m/s^2, 300 m, 5 mph floor", p.on and abs(p.alat - 1.0) < 1e-9 and abs(p.rmax - 30000) < 1e-6 and abs(p.vmin * MPH - 5.0) < 0.01)
table = [(250, None), (200, 31.6), (100, 22.4), (50, 15.8), (30, 12.3), (20, 10.0), (10, 7.1), (3, 5.0)]
got = [(rm, round(sp(rm) * MPH, 1) if sp(rm) else None) for rm, _ in table]
check("radius -> mph: 200 m 31.6, 100 m 22.4, 50 m 15.8, 30 m 12.3, 20 m 10.0, 10 m 7.1, 3 m floor 5.0", all(g == w for (_, g), (_, w) in zip(got[1:], table[1:])), str(got))
check("300 m and gentler: no limit; 299 m limited", sp(300) is None and sp(400) is None and sp(299) is not None and abs(sp(250) * MPH - 35.4) < 0.1)
segs = C.parse(L0.eval("{{100,200,5000},{300,400,40000},{0,50,2000}}"), p)
check("parse drops gentle rows and sorts by distance", len(segs) == 2 and segs[1].a == 0 and segs[2].a == 100)
bad, why = C.parse(L0.eval("{{100,50,5000}}"), p)
check("parse refuses a malformed row", bad is None and "bad curve row" in str(why))
cfgC = L0.eval('dofile("%scurve.lua")' % SCRIPTS)(L0.eval("{autopilot_curve_lat_accel=0.5, autopilot_curve_radius_max=100, autopilot_curve_min_ms=4}"))
p2 = cfgC.params()
check("config overrides: 0.5 m/s^2 -> 50 m 5.0 m/s; radius max 100 m; floor 4 m/s",
      abs(cfgC.speed_for(5000, p2) - 5.0) < 1e-6 and cfgC.speed_for(15000, p2) is None and abs(cfgC.speed_for(500, p2) - 4) < 1e-9)
cap, state, sv = C.cap(segs, 0, 60, 1, 10, 0.15, p)
check("cap: train over a curve -> the curve's speed, state limit", state == "limit" and abs(cap - sp(20)) < 1e-9)

# ================================================================ 2. cruise along a route: slow for a 50 m curve, tail clears, resume
R = 5000
path, A, B = arc_path(R)
L, r = rig([train(path, 150000, v0=12, boiler=dict(pmax=160, p0=160, gen=3, use=2))])
ok, msg = engage(L, r, 1, "cruise", path, curve=[[round(A), round(B), R]], ms=12)
check("cruise engages with the route's curve: " + str(msg)[:140], ok and "slows for 1 sharp curve" in msg)
rec = Rec(A, B)
r.run(300, rec.hook(r))
vlim = math.sqrt(R / 100)
check("front at the curve at or under the curve speed (%.1f mph)" % (vlim * MPH), rec.entry_v is not None and rec.entry_v <= vlim + 0.3,
      "entry %.2f m/s (%.1f mph), limit %.2f" % (rec.entry_v or -1, (rec.entry_v or 0) * MPH, vlim))
check("held at the curve speed until the tail has left the curve", rec.max_overlap <= vlim + 0.35, "max %.2f m/s while on the curve" % rec.max_overlap)
check("not dragged far below the curve speed in the curve", rec.min_in >= vlim - 1.2, "min %.2f" % rec.min_in)
check("status: 'slowing' before, 'limit' on the curve, curve limit 7.1 m/s", "slowing" in rec.states and "limit" in rec.states and abs((rec.limit or 0) - 7.1) < 0.05, str(rec.states) + " " + str(rec.limit))
check("speeds back up to the cruise target after the tail clears", rec.cleared_t is not None and rec.after_max > 11.3, "after %.2f" % rec.after_max)
s1 = st(r)
check("cruise still engaged, cutoff hold still reported (steam)", s1.active and s1.mode == "cruise" and s1.cutoff_state is not None, str(s1.cutoff_state))
check("no curve state once clear of the curve", s1.curve_state is None and s1.curve_cap_ms is None)
# the omap / world.json carries the new keys
enc = json.loads(L.execute('''
    local r, dir = ...
    local ipc = dofile(dir .. "ipc.lua")(r.config, r.util)
    return ipc.encode(r.ap.status_omap())
''', r, SCRIPTS))
check("world.json autopilot block has curve_slowdown / curve_src", enc.get("curve_slowdown") is True and enc.get("curve_src") == "route", str({k: v for k, v in enc.items() if k.startswith("curve")}))

# ================================================================ 3. floor: a very tight curve never asks for less than 5 mph
path3, A3, B3 = arc_path(300)
L, r = rig([train(path3, 150000, v0=10)])
ok, msg = engage(L, r, 1, "cruise", path3, curve=[[round(A3), round(B3 + 2000), 200]], ms=10)
rec3 = Rec(A3, B3 + 2000)
r.run(320, rec3.hook(r))
check("2 m radius -> the 5 mph floor (2.2 m/s)", abs((rec3.limit or 0) - 2.2) < 0.05, str(rec3.limit))
check("crawls through at about the floor (does not stop)", rec3.entry_v is not None and rec3.max_overlap <= 2.2352 + 0.35 and rec3.min_in > 1.4,
      "entry %.2f max %.2f min %.2f" % (rec3.entry_v or -1, rec3.max_overlap, rec3.min_in))
check("drives on after the curve", st(r).active and rec3.after_max > 5)

# ================================================================ 4. gentle curves are ignored
path4, A4, B4 = arc_path(40000)
L, r = rig([train(path4, 250000, v0=14)])
ok, msg = engage(L, r, 1, "cruise", path4, curve=[[round(A4), round(B4), 40000], [round(A4) - 50000, round(A4) - 40000, 31000]], ms=14)
rec4 = Rec(A4, B4)
minv = [99]
r.run(120, lambda t: (rec4.hook(r)(t), minv.__setitem__(0, min(minv[0], r.trains[1].v)))[-1])
check("400 m and 310 m curves: no slowdown (radius max 300 m)", not rec4.states and minv[0] > 13.3 and "slows for" not in str(msg), "min %.2f, %s" % (minv[0], rec4.states))
# a limited curve that is faster than the target does not bind either
path4b, A4b, B4b = arc_path(25000)
L, r = rig([train(path4b, 250000, v0=12)])
ok, msg = engage(L, r, 1, "cruise", path4b, curve=[[round(A4b), round(B4b), 25000]], ms=12)
rec4b = Rec(A4b, B4b)
r.run(120, rec4b.hook(r))
check("250 m curve (35 mph) at a 27 mph target: nothing to do", not rec4b.states and rec4b.max_overlap > 11.5, str(rec4b.states))

# ================================================================ 5. auto-stop: slows for the curve, then stops at the destination
path5, A5, B5 = arc_path(4000, pre=250000, post=60000)
total5 = A5 + (B5 - A5) + 60000
L, r = rig([train(path5, 100000, v0=11)])
ok, msg = engage(L, r, 1, "auto_stop", path5, curve=[[round(A5), round(B5), 4000]], ms=11, stop_cm=round(total5 - 1000))
check("auto-stop engages with the curve: " + str(msg)[:120], ok and "slows for 1 sharp curve" in msg)
rec5 = Rec(A5, B5)
r.run(400, rec5.hook(r))
v5 = math.sqrt(40)
s5 = st(r)
check("auto-stop: curve entry at or under %.1f mph" % (v5 * MPH), rec5.entry_v is not None and rec5.entry_v <= v5 + 0.3 and rec5.max_overlap <= v5 + 0.35,
      "entry %.2f max %.2f" % (rec5.entry_v or -1, rec5.max_overlap))
check("auto-stop still arrives at the destination", s5.active is False and s5.phase == "arrived", str(s5.phase) + " " + str(s5.reason))

# ================================================================ 6. curve then a dispatch hold short (stuck switch)
path6, A6, B6 = arc_path(6000, pre=200000, post=120000)
toe = B6 + 60000
xe, ye = path6[-2]
SW = 0xB001
FP = [round(xe), round(ye + 60000), round(xe), round(ye + 61900), round(xe - 185), round(ye + 61900)]
total6 = B6 + 120000
pieces = [["DD01", 0, round(toe)], ["%X" % SW, round(toe), round(toe + 1900)], ["DD02", round(toe + 1900), round(total6)]]
sws = [["%X" % SW, 0, round(toe), round(toe + 1900), FP]]
L, r = rig([train(path6, 80000, v0=10)], switches=[dict(addr=SW, state=1, max=1, fp=FP)])
r.sw(1).stuck = True
ok, msg = engage(L, r, 1, "cruise", path6, curve=[[round(A6), round(B6), 6000]], ms=10,
                 extra={"head_car": r.id(1, 1), "line_ahead": True, "switches": sws, "pieces": pieces, "sig": "s6"})
check("cruise with a route, a curve and a switch that will not line: " + str(msg)[:100], ok and "slows for 1 sharp curve" in msg)
rec6 = Rec(A6, B6)
held = {"f": None}
def h6(t):
    rec6.hook(r)(t)
    s = st(r)
    if s.phase == "holding" and r.trains[1].v < 0.05 and held["f"] is None: held["f"] = front(r)
r.run(330, h6)
v6 = math.sqrt(60)
check("slowed for the curve first (entry at or under %.1f mph)" % (v6 * MPH), rec6.entry_v is not None and rec6.entry_v <= v6 + 0.3, "entry %.2f" % (rec6.entry_v or -1))
check("then held short of the switch (front stopped before the toe)", held["f"] is not None and held["f"] < toe and held["f"] > toe - 6000,
      "front %.0f m before the toe" % ((toe - held["f"]) / 100 if held["f"] else -1))
r.sw(1).stuck = False
r.run(120)
check("drives on once the switch lines (hold clears)", r.sw(1).state == 0 and front(r) > toe + 1000, "state %s" % r.sw(1).state)

# ================================================================ 7. cruise without a route: the curve profile around the loco (curve_ahead)
path7, A7, B7 = arc_path(5000)
L, r = rig([train(path7, 150000, v0=12)])
ok, msg = cmd(L, r, {"action": "engage", "id": r.id(1, 1), "mode": "cruise", "target_ms": 12})
check("plain cruise engages (no route)", ok)
ext = [-(4 * 1500) - 700, 700]
ok2, msg2 = cmd(L, r, {"action": "curve_ahead", "id": r.id(1, 1), "points": pts3(path7), "curve": [[round(A7), round(B7), 5000]], "ext": ext, "sig": "ahead1"})
check("curve_ahead accepted: " + str(msg2)[:100], ok2 and "1 curve" in msg2)
rec7 = Rec(A7, B7)
r.run(300, rec7.hook(r))
s7 = st(r)
check("cruise without a route: front at the curve at or under 15.8 mph", rec7.entry_v is not None and rec7.entry_v <= vlim + 0.3 and rec7.max_overlap <= vlim + 0.35,
      "entry %.2f max %.2f" % (rec7.entry_v or -1, rec7.max_overlap))
check("status: curve_src ahead, the profile's sig, back to 12 m/s after", s7.curve_src == "ahead" and s7.curve_ahead_sig == "ahead1" and rec7.after_max > 11.3, str(s7.curve_src))
# the same profile sent reversed (the loco runs toward lower along): direction comes from the motion
L, r = rig([train(path7, 150000, v0=12)])
cmd(L, r, {"action": "engage", "id": r.id(1, 1), "mode": "cruise", "target_ms": 12})
rev = list(reversed(path7))
tot7 = sum(math.hypot(path7[i][0] - path7[i - 1][0], path7[i][1] - path7[i - 1][1]) for i in range(1, len(path7)))
ok3, _ = cmd(L, r, {"action": "curve_ahead", "id": r.id(1, 1), "points": pts3(rev), "curve": [[round(tot7 - B7), round(tot7 - A7), 5000]], "ext": [-700, 4 * 1500 + 700], "sig": "rev"})
rec7b = Rec(A7, B7)
r.run(170, rec7b.hook(r))
check("reversed profile (train runs toward lower along): same result", ok3 and rec7b.entry_v is not None and rec7b.entry_v <= vlim + 0.3 and rec7b.max_overlap <= vlim + 0.35,
      "entry %.2f max %.2f" % (rec7b.entry_v or -1, rec7b.max_overlap))
# refused far from the loco; ignored with a route
far = [[x + 5000, y + 5000, 0] for x, y, _ in pts3(path7)]
ok4, msg4 = cmd(L, r, {"action": "curve_ahead", "id": r.id(1, 1), "points": far, "curve": [], "ext": ext, "sig": "far"})
check("a profile 50 m away from the loco is refused", not ok4 and "from the curve profile" in str(msg4), str(msg4))
L, r = rig([train(path7, 150000, v0=12)])
engage(L, r, 1, "cruise", path7, curve=[], ms=12)
ok5, msg5 = cmd(L, r, {"action": "curve_ahead", "id": r.id(1, 1), "points": pts3(path7), "curve": [[round(A7), round(B7), 5000]], "ext": ext, "sig": "x"})
check("a train with its route keeps its own profile (curve_ahead ignored)", ok5 and "route's own curve profile" in str(msg5) and st(r).curve_ahead_sig is None)
# leaving the profile drops it
L, r = rig([train(path7, 150000, v0=12)])
cmd(L, r, {"action": "engage", "id": r.id(1, 1), "mode": "cruise", "target_ms": 12})
short = [[0, 0, 0], [160000, 0, 0], [160000, 50000, 0]]
cmd(L, r, {"action": "curve_ahead", "id": r.id(1, 1), "points": short, "curve": [], "ext": ext, "sig": "short"})
r.run(30)
check("a train that leaves the profile drops it (the map sends a new one)", st(r).curve_ahead_sig is None and any("left the curve profile" in str(r.logs[i]) for i in range(1, len(r.logs) + 1)))

# ================================================================ 8. on / off, manual override, no curve.lua
L, r = rig([train(path, 150000, v0=12)])
engage(L, r, 1, "cruise", path, curve=[[round(A), round(B), R]], ms=12, extra={"curve_slowdown": False})
rec8 = Rec(A, B)
r.run(170, rec8.hook(r))
check("curve_slowdown false at engage: no slowdown", rec8.max_overlap > 11 and not rec8.states and st(r).curve_slowdown is False, "max %.2f" % rec8.max_overlap)
L, r = rig([train(path, 150000, v0=12)])
engage(L, r, 1, "cruise", path, curve=[[round(A), round(B), R]], ms=12)
okt, mt = cmd(L, r, {"action": "curve_slowdown", "id": r.id(1, 1), "enabled": False})
rec8b = Rec(A, B)
r.run(170, rec8b.hook(r))
check("live curve_slowdown off: no slowdown", okt and rec8b.max_overlap > 11, "max %.2f" % rec8b.max_overlap)
bad_t, mbad = cmd(L, r, {"action": "curve_slowdown", "id": r.id(1, 1), "enabled": "yes"})
check("curve_slowdown needs a boolean", not bad_t)
# config off by default
L, r = rig([train(path, 150000, v0=12)], config={"autopilot_curve_slowdown": False})
engage(L, r, 1, "cruise", path, curve=[[round(A), round(B), R]], ms=12)
check("autopilot_curve_slowdown = false: off unless the engage asks", st(r).curve_slowdown is False)
# manual override while slowing for a curve
L, r = rig([train(path, 150000, v0=12)])
engage(L, r, 1, "cruise", path, curve=[[round(A), round(B), R]], ms=12)
seen = {"t": None}
def h8(t):
    s = st(r)
    if s.active and s.curve_state == "slowing" and seen["t"] is None:
        seen["t"] = t
        r.car(1, 1).brake = 0.9 if r.car(1, 1).brake < 0.5 else 0.0
        return True
r.run(170, h8)
r.run(1)
s8 = st(r)
check("moving a lever while slowing for a curve is still a manual override", seen["t"] is not None and s8.active is False and "manual override" in str(s8.reason), str(s8.reason))
# without curve.lua: rows are ignored, nothing breaks
L, r = rig([train(path, 150000, v0=12)], no_curve=True)
ok9, m9 = engage(L, r, 1, "cruise", path, curve=[[round(A), round(B), R]], ms=12)
rec9 = Rec(A, B)
r.run(170, rec9.hook(r))
okn, mn = cmd(L, r, {"action": "curve_slowdown", "id": r.id(1, 1), "enabled": True})
check("without curve.lua: engage works, no slowdown, curve_slowdown refused politely", ok9 and rec9.max_overlap > 11 and not okn and "not available" in str(mn) and st(r).curve_slowdown is None)
# bad rows refuse the engage
L, r = rig([train(path, 150000, v0=12)])
okb, mb = engage(L, r, 1, "cruise", path, curve=[[5, 1, 100]], ms=12)
check("a malformed curve row refuses the engage", not okb and "bad curve row" in str(mb), str(mb))

print("%d passed, %d failed" % (passes, fails))
sys.exit(1 if fails else 0)
