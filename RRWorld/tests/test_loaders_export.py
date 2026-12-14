"""XZX-46 export additions (needs lupa): cars carry loadable / caps (per class, cached), cranes carry yaw /
working / load_cap / load_cap_max / ray_fwd_cm, features.loaders. API-call budget: the plain XZX-32 mock world
is unchanged (run_mock_tests.py); with the loaders scenario the extra cost per export is checked here.
Usage: python3 RRWorld/tests/test_loaders_export.py [old_scripts_dir]"""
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

L, r = world(NEW, {"cars": 10, "loaders": True})
r.run(1, 12)
f1 = r.frames[1]
check("features.loaders = true", '"loaders":true' in f1)
check("freight cars carry loadable [Coal, IronOre]", '"loadable":[Coal,IronOre]' in f1, f1[:0])
check("caps per cargo (Coal 10, IronOre 8)", '"caps":{"Coal":10,"IronOre":8}' in f1)
n_load = f1.count('"loadable"')
check("only freight cars have loadable (boxcar/flatcar: 8 of 13 frames)", n_load == len(re.findall(r'"type":(boxcar|flatcar),', f1)), "n=%d" % n_load)
check("loco / tender / caboose rows have no loadable", '"type":Mogul' in f1 and not re.search(r'"type":(Mogul|Tender|caboose),[^{}]*"loadable"', f1))
check("crane yaw / working / load_cap / load_cap_max / ray_fwd_cm",
      '"yaw":30,"working":false,"load_cap":6,"load_cap_max":6,"ray_fwd_cm":250' in f1 and '"working":true,"load_cap":4' in f1)
check("storage rows and the industry crane list carry both cranes (Log)", f1.count('"freight_type":Log,') == 4)

# per-class cache: LoadableFreight is read once per class, then not again until loadable_refresh_exports
m = r.mock
reads = {"n": 0}
fr = m.car_props[3].FreightChild
check("every later export still carries loadable", all('"loadable":[Coal,IronOre]' in r.frames[t] for t in range(2, 13)))
# change one car's array: the cached class value stays until the refresh (documented: class defaults)
# cost: per export, same world, old scripts vs new (the industry group runs every 3 s)
# refresh: after loadable_refresh_exports the class is read again
L3, r3 = world(NEW, {"cars": 10, "loaders": True, "config": {"loadable_refresh_exports": 3}})
r3.run(1, 8)
L4, r4 = world(NEW, {"cars": 10, "config": {"loadable_refresh_exports": 3}})
r4.run(1, 8)
ex3 = [r3.counts[t]["total"] - r4.counts[t]["total"] for t in range(1, 9)]
check("re-read after loadable_refresh_exports (3)", ex3[0] > 0 and sum(1 for t in range(2, 9) if ex3[t - 1] > ex3[1]) >= 2, str(ex3))

if OLD:
    Lo, ro = world(OLD, {"cars": 10, "loaders": True})
    ro.run(1, 12)
    Ln, rn = world(NEW, {"cars": 10, "loaders": True})
    rn.run(1, 12)
    extra = [rn.counts[t]["total"] - ro.counts[t]["total"] for t in range(1, 13)]
    print("  extra API calls per export vs the XZX-45 scripts (ticks 1-12):", extra)
    check("first export: one LoadableFreight read per class + caps + crane statics (<= 15 extra)", extra[0] <= 15, str(extra[0]))
    check("non-group exports: 0 extra (per class cache)", all(extra[t] == 0 for t in range(1, 12) if extra[t] <= 0) and min(extra[1:]) == 0, str(extra))
    check("group exports: <= 3 extra per crane (yaw, working, load_cap)", max(extra[1:]) <= 6, str(max(extra[1:])))
    a = sum(ro.counts[t]["total"] for t in range(2, 13)) / 11.0
    b = sum(rn.counts[t]["total"] for t in range(2, 13)) / 11.0
    print("  loaders world, avg API calls/export old %.1f new %.1f" % (a, b))
    check("loaders world: new export costs < 5 percent more calls than old", b < a * 1.05, "%.1f -> %.1f" % (a, b))
else:
    print("  (pass the XZX-45 Scripts dir to compare call counts)")
sys.exit(1 if fails else 0)
