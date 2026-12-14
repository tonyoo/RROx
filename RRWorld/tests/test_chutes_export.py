"""XZX-49 chute export (needs lupa): chutes on product storages and on the industry, kind "chute", cargo from
TypeOfFreight, spout world position from EndLocationMeshComp, loading flag, aimable flags, storage id; fixed facts
read once per chute; educt chutes left out; crane-only worlds unchanged.
Usage: python3 RRWorld/tests/test_chutes_export.py [old_scripts_dir]"""
import sys, os, re
from lupa import LuaRuntime
HERE = os.path.dirname(os.path.abspath(__file__))
NEW = os.path.join(HERE, "..", "Scripts")
OLD = sys.argv[1] if len(sys.argv) > 1 else None
fails = 0
def check(name, ok, extra=""):
    global fails
    print(("PASS " if ok else "FAIL ") + name + (" " + extra if extra else ""))
    if not ok: fails += 1
def lua_lit(v):
    if isinstance(v, dict): return "{" + ",".join("%s=%s" % (k, lua_lit(x)) for k, x in v.items()) + "}"
    if isinstance(v, bool): return "true" if v else "false"
    if isinstance(v, str): return '"%s"' % v
    return repr(v)
def world(scripts, sc):
    L = LuaRuntime(unpack_returned_tuples=True)
    mk = L.eval('dofile("%s/mock_world.lua")' % HERE)
    return L, mk(scripts + "/", L.eval("(" + lua_lit(sc) + ")"))

L, r = world(NEW, {"cars": 10, "chutes": True, "loaders": True})
r.run(1, 8)
f1 = r.frames[1]
ind = f1[f1.find('"name":Coalmine'):]
check("coal mine industry exported", '"name":Coalmine' in f1)
check("storage chute: kind chute, Coal, spout, not aimable",
      '"kind":chute,"class":BP_chute_coalmine_C,"freight_type":Coal,"x":20000,"y":900,"z":500,"yaw":90,"spout_x":20000,"spout_y":120,"spout_z":420,"loading":false,"aim_yaw":false,"aim_pitch":false' in f1)
check("industry chute: aimable, loading, storage_id = the coal storage",
      re.search(r'"class":BP_chute_CoalTower_C,[^{}]*"loading":true,"aim_yaw":true,"aim_pitch":true,"storage_id":', f1) is not None)
sid = re.search(r'"role":product,"id":([^,]+),"type":Coal', f1)
check("storage_id points at the product storage", sid is not None and ('"storage_id":%s}' % sid.group(1)) in f1, sid.group(1) if sid else "")
check("industry chutes list has both chutes once", ind.count('"class":BP_chute_coalmine_C') == 2 and ind.count('"class":BP_chute_CoalTower_C') == 1,
      "storage list + industry list")
check("educt (unloading) chute left out", "BP_chute_unload_C" not in f1)
check("industries without chutes have no chutes key", f1[f1.find('"name":Sawmill'):f1.find('"name":Coalmine')].count('"chutes"') == 0)
check("every export carries the chutes", all('"spout_y":120' in r.frames[t] for t in range(1, 9)))
# cost: the fixed facts once per chute
L2, r2 = world(NEW, {"cars": 10, "chutes": True, "loaders": True, "config": {"industry_interval_seconds": 0}})
r2.run(1, 4)
d = [r2.counts[t]["total"] for t in range(1, 5)]
check("later group refreshes cost less than the first (statics cached)", d[1] < d[0] and d[2] == d[1], str(d))
if OLD:
    Lo, ro = world(OLD, {"cars": 10, "chutes": True, "loaders": True})
    ro.run(1, 8)
    extra = [r.counts[t]["total"] - ro.counts[t]["total"] for t in range(1, 9)]
    print("  extra API calls per export vs the old scripts:", extra)
    check("non-group exports: 0 extra", min(extra[1:]) == 0, str(extra))
    check("group exports: small (<= 40 per refresh for 2 chutes)", max(extra[1:]) <= 40, str(max(extra[1:])))
    Lc, rc = world(OLD, {"cars": 10, "loaders": True}); rc.run(1, 6)
    Ln, rn = world(NEW, {"cars": 10, "loaders": True}); rn.run(1, 6)
    check("crane-only world: identical output", all(rc.frames[t] == rn.frames[t] for t in range(1, 7)))
sys.exit(1 if fails else 0)
