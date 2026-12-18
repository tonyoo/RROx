"""XZX-64 unload point export (needs lupa): each educt (input) storage carries its actor position x/y/z and yaw,
plus rx/ry/rz of its FreightReceiver when it has one; product storages get no position keys; educt chutes stay out
of the loading chutes. Older behaviour for everything else is unchanged.
Usage: python3 RRWorld/tests/test_unload_export.py [old_scripts_dir]"""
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

L, r = world(NEW, {"cars": 10, "unload": True, "loaders": True, "chutes": True})
r.run(1, 8)
f1 = r.frames[1]
saw = f1[f1.find('"name":Sawmill2'):]
saw = saw[:saw.find(']}]') + 3]
e1 = re.search(r'\{"role":educt[^{}]*?"type":Log[^{}]*\}', saw)
e2 = re.search(r'\{"role":educt[^{}]*?"type":Coal[^{}]*\}', saw)
check("sawmill with two educt storages exported", e1 is not None and e2 is not None, saw[:400])
if e1 and e2:
    check("educt with receiver: storage position and yaw", '"x":2800,"y":-900,"z":40,"yaw":90' in e1.group(0), e1.group(0))
    check("educt with receiver: receiver position rx/ry/rz", '"rx":3000,"ry":-400,"rz":50' in e1.group(0), e1.group(0))
    check("educt without receiver: storage position, no rx", '"x":3600,"y":-900' in e2.group(0) and '"rx"' not in e2.group(0), e2.group(0))
prod = re.findall(r'\{"role":product.*?\]', f1)
check("product storages carry no position keys", len(prod) > 0 and all('"x"' not in p and '"rx"' not in p for p in prod), str(len(prod)))
check("educt (unloading) chute still left out of the loading chutes", "BP_chute_unload_C" not in f1)
check("every export carries the unload positions", all('"rx":3000' in r.frames[t] for t in range(1, 9)))
if OLD:
    Lo, ro = world(OLD, {"cars": 10, "unload": True, "loaders": True, "chutes": True}); ro.run(1, 8)
    check("old build: educt storages have no position", '"rx"' not in ro.frames[1] and '"yaw":90' not in ro.frames[1][ro.frames[1].find('"name":Sawmill2'):])
    for sc in ({"cars": 10, "loaders": True}, {"cars": 10}):
        La, ra = world(OLD, sc); ra.run(1, 6)
        Lb, rb = world(NEW, sc); rb.run(1, 6)
        check("world without educt storages %s: identical output" % sc, all(ra.frames[t] == rb.frames[t] for t in range(1, 7)))
    extra = [r.counts[t]["total"] - ro.counts[t]["total"] for t in range(1, 9)]
    print("  extra API calls per export vs the old scripts:", extra)
    check("extra cost small (<= 40 calls per export for 2 educt storages)", max(extra) <= 40, str(max(extra)))
print("ALL PASS" if not fails else "%d FAIL" % fails)
sys.exit(1 if fails else 0)
