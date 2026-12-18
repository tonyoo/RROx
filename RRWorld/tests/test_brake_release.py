
"""XZX-63 tests: autopilot and long air-brake releases (RRWorld/Scripts/autopilot.lua).
A long train's air brakes bleed off slowly after the brake lever is released, and the lever readback
(MyBrake.BrakeValue) can drift back toward the applied value meanwhile. The autopilot must not read that as
"manual override (brake)", must keep the regulator closed meanwhile, and must still let go when a player
really applies the brake.
Usage: python3 test_brake_release.py [scripts_dir]   (default ../Scripts)"""
import sys, os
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

def straight(length_m, n=20):
    return [[i * length_m * 100 / n, 0, 0] for i in range(n + 1)]

CHAIN = """
-- XZX-63: couple n-1 plain cars behind the loco so the autopilot can count the train (CoupledCarRear chain)
function(n)
    local cars = FindAllOf("Framecar")
    local prev = cars[1]
    for i = 2, n do
        local c = { IsValid = function() return true end, GetAddress = function() return 0xABC123 + i * 16 end }
        prev.CoupledCarRear = c
        c.CoupledCarFront = prev
        prev = c
    end
end
"""

def rig(sc, cars=1):
    L = LuaRuntime(unpack_returned_tuples=True)
    L.execute("os.getenv = (function(f) return function(k) return f(k) end end)(os.getenv)")
    mk = L.eval('dofile("%s/autopilot_sim.lua")' % HERE)
    r = mk(SCRIPTS, L.eval("(" + lua_lit(sc) + ")"))
    if cars > 1:
        L.eval(CHAIN)(cars)
    return L, r

def mu_rig(sc):
    L = LuaRuntime(unpack_returned_tuples=True)
    mk = L.eval('dofile("%s/mu_sim.lua")' % HERE)
    return L, mk(SCRIPTS, L.eval("(" + lua_lit(sc) + ")"))

ID = "ABC123"

def bleed_value(e, secs, mode):
    f = e / secs
    if mode == "late": f = 0 if f < 0.6 else (f - 0.6) / 0.4
    return 1.0 - f

# ================================================================ 1. single loco, 73-car train, 80 s bleed
def single(mode, cars=73, player=None, cfg=None, secs_run=150):
    sc = {"points": straight(20000), "train_kg": 1500000, "brake0": 1.0}
    if cfg: sc["config"] = cfg
    L, r = rig(sc, cars)
    ok, msg = r.ap.command(L.eval('({action="engage", id="%s", mode="cruise", target_ms=8})' % ID))
    assert ok, msg
    t0 = {"v": None, "p": False}
    def hook(t):
        if t0["v"] is None and r.st.brake < 0.5 and t > 0.1: t0["v"] = t
        if t0["v"] is not None and t - t0["v"] < 80 and not t0["p"]:
            r.st.brake = bleed_value(t - t0["v"], 80, mode)
        if player and t0["v"] is not None and not t0["p"] and t - t0["v"] >= player[0]:
            t0["p"] = True
            player[1](r)
    r.run(secs_run, hook)
    return r

def tr_(r): return [r.trace[i] for i in range(1, len(r.trace) + 1)]

for mode in ("ramp", "late"):
    r = single(mode)
    tr = tr_(r)
    st = r.ap.status()
    check("73-car train, 80 s air-brake bleed (%s): stays engaged" % mode, st.active, st.reason)
    rel = [p for p in tr if p["phase"] == "releasing brakes"]
    check("  status shows 'releasing brakes' while bleeding off (%s)" % mode, len(rel) > 100, "%d ticks" % len(rel))
    check("  regulator stays closed while bleeding off (%s)" % mode, all(p["reg"] <= 0.005 for p in rel))
    after = [p for p in tr if p["t"] > 100]
    check("  drives off once the brakes are released (%s)" % mode, any(p["v"] > 2 for p in after), "max v %.2f" % max(p["v"] for p in after))

r = single("ramp", cfg={"autopilot_brake_release_wait": False})
st = r.ap.status()
check("autopilot_brake_release_wait = false: old behaviour (manual override (brake))", (not st.active) and st.reason == "manual override (brake)", st.reason)

r = single("ramp", cars=1)
st = r.ap.status()
check("short train: an 80 s bleed that keeps falling is waited for past the short grace", st.active, st.reason)

# ================================================================ 2. a player applying the brake still disengages
def player_full(r): r.st.brake = 1.0
def player_partial_up(r): r.st.brake = min(1.0, r.st.brake + 0.3)
r = single("ramp", player=(30, player_full))
st = r.ap.status()
check("player applies full brake while bleeding off: manual override (brake)", (not st.active) and st.reason == "manual override (brake)", st.reason)
r = single("ramp", player=(40, player_partial_up))
st = r.ap.status()
check("player applies more brake (+0.3) while bleeding off: manual override (brake)", (not st.active) and st.reason == "manual override (brake)", st.reason)

L, r = rig({"points": straight(20000), "train_kg": 300000, "brake0": 1.0}, 73)
r.ap.command(L.eval('({action="engage", id="%s", mode="cruise", target_ms=8})' % ID))
r.run(40)
r.st.brake = 0.6
r.run(1)
st = r.ap.status()
check("after the release: player applies brake -> manual override (brake)", (not st.active) and "manual override (brake)" in st.reason, st.reason)

L, r = rig({"points": straight(20000), "train_kg": 300000, "brake0": 1.0}, 5)
r.ap.command(L.eval('({action="engage", id="%s", mode="cruise", target_ms=8})' % ID))
held = {"t0": None}
def hold(t):
    if held["t0"] is None and r.st.brake < 0.5 and t > 0.1: held["t0"] = t
    if held["t0"] is not None: r.st.brake = 1.0
r.run(60, hold)
st = r.ap.status()
check("brake held at 1 (not bleeding) on a 5-car train: override after the grace time", (not st.active) and st.reason == "manual override (brake)",
      "%s at %.1f s" % (st.reason, r.st.t))
check("  ... not before the grace time (10 + 1.5 x 5 = 17.5 s)", held["t0"] is not None and r.st.t > held["t0"] + 17,
      "ended %.1f s after release" % (r.st.t - (held["t0"] or 0)))

L, r = rig({"points": straight(20000), "train_kg": 300000, "brake0": 1.0}, 73)
r.ap.command(L.eval('({action="engage", id="%s", mode="cruise", target_ms=8})' % ID))
t0 = {"v": None}
def bleed(t):
    if t0["v"] is None and r.st.brake < 0.5 and t > 0.1: t0["v"] = t
    if t0["v"] is not None and t - t0["v"] < 80: r.st.brake = bleed_value(t - t0["v"], 80, "ramp")
r.run(30, bleed)
st = r.ap.status()
check("status: phase 'releasing brakes', pct, seconds left, car count 73",
      st.phase == "releasing brakes" and st.brake_release_pct is not None and st.brake_release_left_s is not None and st.brake_release_cars == 73,
      "%s pct=%s left=%s cars=%s" % (st.phase, st.brake_release_pct, st.brake_release_left_s, st.brake_release_cars))
r.run(90, bleed)
st = r.ap.status()
check("status: release fields gone once released", st.active and st.brake_release_pct is None and st.phase != "releasing brakes", "%s %s" % (st.phase, st.reason))

# ================================================================ 3. 4 locos in MU, 69 cars + 4 locos
LOCOS = {1, 2, 40, 73}
def four(mode, player=None):
    cars = []
    for i in range(1, 74):
        cars.append({"loco": True, "rev": 0.6, "brake": 1.0} if i in LOCOS else {})
    L, r = mu_rig({"cars": cars, "train_kg": 2500000})
    r.graph(); r.step()
    ok, msg = r.ap.command(L.eval('({action="engage", id="%s", mode="cruise", target_ms=8})' % r.id(1)))
    assert ok, msg
    t0 = {"v": None, "p": False}
    def hook(t):
        if t0["v"] is None and r.cars[1].brake < 0.5 and t > 0.1: t0["v"] = t
        if t0["v"] is not None and t - t0["v"] < 80 and not t0["p"]:
            v = bleed_value(t - t0["v"], 80, mode)
            for i in LOCOS: r.cars[i].brake = v
        if player and t0["v"] is not None and not t0["p"] and t - t0["v"] >= player[0]:
            t0["p"] = True
            player[1](r)
    r.run(160, hook)
    return r, msg

for mode in ("ramp", "late"):
    r, msg = four(mode)
    st = r.ap.status()
    tr = tr_(r)
    check("4 locos MU, 73-car train, 80 s bleed (%s): engaged with 4 locos" % mode, "4 locos" in msg, msg)
    check("  stays engaged (%s)" % mode, st.active, st.reason)
    rel = [p for p in tr if p["phase"] == "releasing brakes"]
    check("  'releasing brakes' shown, all regulators closed (%s)" % mode,
          len(rel) > 100 and all(all((p["reg%d" % k] or 0) <= 0.005 for k in range(1, 5)) for p in rel), "%d ticks" % len(rel))
    check("  drives off after the release (%s)" % mode, any(p["v"] > 2 for p in tr if p["t"] > 110), st.reason)

def helper_brake(r): r.cars[40].brake = 1.0
r, msg = four("ramp", player=(30, helper_brake))
st = r.ap.status()
check("4 locos MU: player applies the brake on a helper while bleeding off -> manual override (brake on helper loco)",
      (not st.active) and "manual override (brake on helper loco" in st.reason, st.reason)
def lead_brake(r): r.cars[1].brake = 1.0
r, msg = four("ramp", player=(30, lead_brake))
st = r.ap.status()
check("4 locos MU: player applies the brake on the lead while bleeding off -> manual override (brake)",
      (not st.active) and st.reason == "manual override (brake)", st.reason)

print()
print("FAILED %d" % fails if fails else "ALL PASS")
sys.exit(1 if fails else 0)
