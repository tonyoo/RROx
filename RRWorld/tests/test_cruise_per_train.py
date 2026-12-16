"""XZX-56: cruise target speed per train. The game side (autopilot.lua) keeps each train's target in its own
session (keyed by the lead loco); this checks that engaging one train at a new target never changes another, and
that an MU consist shares the target of the loco it was engaged from.
Rig: multi_sim.lua (separate trains, each its own body), lupa's Lua 5.4.
Usage: python3 test_cruise_per_train.py [scripts_dir]   (default ../Scripts)"""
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

def rig(trains):
    L = LuaRuntime(unpack_returned_tuples=True)
    mk = L.eval('dofile("%s/multi_sim.lua")' % HERE)
    return L, mk(SCRIPTS, L.eval("(" + lua_lit({"trains": trains}) + ")"))

def cmd(L, r, args): return r.ap.command(L.eval("(" + lua_lit(args) + ")"))
def car(r, k, i): return r.car(k, i)
def cruise(L, r, k, i, ms): return cmd(L, r, {"action": "engage", "id": r.id(k, i), "mode": "cruise", "target_ms": ms})
def tgt(r, k, i=1): return r.ap.status(r.id(k, i)).target_ms

# Train A: 2 locos (MU) + 3 cars. Train B: 1 loco + 3 cars. Train C: 1 loco + 2 cars.
def three():
    A = {"cars": [dict(loco=True), dict(loco=True)] + [{}] * 3, "train_kg": 350000}
    B = {"cars": [dict(loco=True)] + [{}] * 3, "train_kg": 200000}
    C = {"cars": [dict(loco=True)] + [{}] * 2, "train_kg": 150000}
    L, r = rig([A, B, C])
    for k in (1, 2, 3): car(r, k, 1).rev = 0.6
    car(r, 1, 2).rev = 0.6
    r.graph(); r.step()
    return L, r

L, r = three()
okA, mA = cruise(L, r, 1, 1, 9)
okB, mB = cruise(L, r, 2, 1, 4)
okC, mC = cruise(L, r, 3, 1, 6)
check("A, B, C engage cruise at 9, 4, 6 m/s", okA and okB and okC, "%s | %s | %s" % (mA, mB, mC))
check("each train reports its own target", (tgt(r, 1), tgt(r, 2), tgt(r, 3)) == (9, 4, 6), str((tgt(r, 1), tgt(r, 2), tgt(r, 3))))

# change A's target (re-engage A at 12): B and C keep theirs
ok, m = cruise(L, r, 1, 1, 12)
check("A re-engaged at 12 m/s", ok, str(m))
check("B and C keep their own targets after A's change", (tgt(r, 1), tgt(r, 2), tgt(r, 3)) == (12, 4, 6), str((tgt(r, 1), tgt(r, 2), tgt(r, 3))))
# change B
ok, m = cruise(L, r, 2, 1, 5)
check("B re-engaged at 5 m/s; A and C unchanged", ok and (tgt(r, 1), tgt(r, 2), tgt(r, 3)) == (12, 5, 6), str((tgt(r, 1), tgt(r, 2), tgt(r, 3))))

r.run(150)
va, vb, vc = r.trains[1].v, r.trains[2].v, r.trains[3].v
check("A cruises at its own 12 m/s", abs(va - 12) <= 0.6, "%.2f" % va)
check("B cruises at its own 5 m/s", abs(vb - 5) <= 0.5, "%.2f" % vb)
check("C cruises at its own 6 m/s", abs(vc - 6) <= 0.5, "%.2f" % vc)

# MU: engage A from its helper loco; the helper reports the same target; B and C unchanged
ok, m = cruise(L, r, 1, 2, 7)
check("A engaged from its helper loco at 7 m/s", ok, str(m))
check("MU: lead and helper loco show the same target (7)", tgt(r, 1, 1) == 7 and tgt(r, 1, 2) == 7, str((tgt(r, 1, 1), tgt(r, 1, 2))))
check("B and C unchanged by A's MU re-engage", (tgt(r, 2), tgt(r, 3)) == (5, 6), str((tgt(r, 2), tgt(r, 3))))

# disengage B, change C, re-engage B at a new target: A and C keep theirs
cmd(L, r, {"action": "disengage", "id": r.id(2, 1)})
cruise(L, r, 3, 1, 8)
ok, m = cruise(L, r, 2, 1, 3)
check("B re-engaged at 3 m/s after disengage; A stays 7, C is 8", ok and (tgt(r, 1), tgt(r, 2), tgt(r, 3)) == (7, 3, 8), str((tgt(r, 1), tgt(r, 2), tgt(r, 3))))
check("three sessions still run", r.ap.count() == 3)

print("\nALL PASS" if fails == 0 else "\n%d FAILED" % fails)
sys.exit(1 if fails else 0)
