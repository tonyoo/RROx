"""XZX-32 tests for the Lua exporter (needs `pip install lupa`).
  1. new export.tick output is identical to the old one (plain cars, locos, tender, switches, players, previews)
  2. API calls per export for a 237-car world and a 60+ car train, old vs new
  3. cars added / removed / renamed show up (list refresh, invalidate_frames), 70 cars all exported (no 64 cap)
Usage: python3 run_mock_tests.py <old_scripts_dir> <new_scripts_dir>"""
import sys, os
from lupa import LuaRuntime
OLD, NEW = sys.argv[1], sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
fails = 0
def check(name, ok, extra=""):
    global fails
    print(("PASS " if ok else "FAIL ") + name + (" " + extra if extra else ""))
    if not ok: fails += 1
def world(scripts, sc):
    L = LuaRuntime(unpack_returned_tuples=True)
    L.execute("os.getenv = (function(f) return function(k) return f(k) end end)(os.getenv)")
    mk = L.eval('dofile("%s/mock_world.lua")' % HERE)
    return L, mk(scripts, L.eval("(" + lua_lit(sc) + ")"))
def lua_lit(v):
    if isinstance(v, dict): return "{" + ",".join("%s=%s" % (k, lua_lit(x)) for k, x in v.items()) + "}"
    if isinstance(v, bool): return "true" if v else "false"
    if isinstance(v, str): return '"%s"' % v
    return repr(v)
import re
# XZX-36 added world.autopilot and features.autopilot, XZX-37 world.mu and features.mu_sync, XZX-39
# world.autopilots; strip them so the XZX-32 comparison still holds.
def norm(s):
    s = re.sub(r',"autopilots":\[[^\[\]]*\]', '', s)
    s = re.sub(r',"autopilot":\{[^{}]*\}', '', s)
    s = re.sub(r',"mu":\{[^{}]*\}', '', s)
    s = re.sub(r',"mu_sync":(true|false)', '', s)
    s = re.sub(r',"dispatch":(true|false)', '', s)   # XZX-45 features.dispatch
    s = re.sub(r',"loaders":(true|false)', '', s)   # XZX-46 features.loaders
    s = re.sub(r',"curve":(true|false)', '', s)   # XZX-48 features.curve
    return re.sub(r',"autopilot":(true|false)', '', s)
def get(r, k): return r[k]
def avg(xs): return sum(xs) / len(xs)

# 1. equivalence
for label, sc in (("12 cars", {"cars": 10}), ("73 cars (64+ train)", {"cars": 70, "tracks": 300}), ("237 cars", {"cars": 234, "tracks": 1809})):
    Lo, ro = world(OLD + "/", sc)
    Ln, rn = world(NEW + "/", sc)
    N = 24
    ro.run(1, N); rn.run(1, N)
    same = all(norm(ro.frames[t]) == norm(rn.frames[t]) for t in range(1, N + 1))
    bad = [t for t in range(1, N + 1) if norm(ro.frames[t]) != norm(rn.frames[t])]
    check("world.json identical old vs new, %s, %d exports" % (label, N), same, "" if same else "first diff tick %s" % bad[:3])
    # tracks file: first write and last write
    wo, wn = ro.mock.wrote["world_tracks.json"], rn.mock.wrote["world_tracks.json"]
    check("world_tracks.json: last new write equals old last write, %s" % label, wo[len(wo)] == wn[len(wn)])
    nframes = ro.frames[1].count('"loco"')
    check("car rows present (%s): old %d new %d" % (label, nframes, rn.frames[1].count('"loco"')), nframes == rn.frames[1].count('"loco"') and nframes > 0)

# 2. call counts
print()
for label, sc in (("237 cars / 1843 tracks", {"cars": 234, "tracks": 1840}), ("73-car train / 300 tracks", {"cars": 70, "tracks": 300})):
    Lo, ro = world(OLD + "/", sc); Ln, rn = world(NEW + "/", sc)
    N = 40
    ro.run(1, N); rn.run(1, N)
    for key in ("total", "find", "fullname", "valid", "prop", "method"):
        a = [ro.counts[t][key] for t in range(2, N + 1)]; b = [rn.counts[t][key] for t in range(2, N + 1)]
        print("  %-26s %-8s old avg %8.0f  new avg %8.0f  (new max %d)" % (label, key, avg(a), avg(b), max(b)))
    ao = avg([ro.counts[t]["total"] for t in range(2, N + 1)]); an = avg([rn.counts[t]["total"] for t in range(2, N + 1)])
    check("API calls per export drop by >50%% (%s): %.0f -> %.0f" % (label, ao, an), an < ao * 0.5)
    print("  interpreter ms/export (mock, relative): old %.1f new %.1f" % (avg([ro.ms[t] for t in range(2, N + 1)]), avg([rn.ms[t] for t in range(2, N + 1)])))

# 3. dynamics
print()
Ln, rn = world(NEW + "/", {"cars": 70, "tracks": 300})
rn.run(1, 3)
check("73-car train: all 73 cars exported (no 64 cap)", rn.frames[3].count('"loco"') == 72 + 1 or rn.frames[3].count('"loco"') == 73, "count=%d" % rn.frames[3].count('"loco"'))
m = rn.mock
check("preview model not exported", "Car 9999" not in rn.frames[3])
# rename: change the name; before invalidate it may be stale (cached), after invalidate it is fresh
m.car_props[10].FrameName = "Renamed"
rn.run(4, 4)
stale = "Renamed" not in rn.frames[4]
m.export.invalidate_frames()
rn.run(5, 5)
check("rename shows after invalidate_frames", "Renamed" in rn.frames[5], "(was cached before: %s)" % stale)
# car removed: gone on the very next export (alive filter); car added: shown within frame_list_refresh_ticks (3)
m.cars[20].__dead = True
rn.run(6, 6)
check("destroyed car dropped on the next export", rn.frames[6].count('"loco"') == rn.frames[5].count('"loco"') - 1)
m.add_car(5000)
seen_at = None
for tick in range(7, 12):
    rn.run(tick, tick)
    if "Car 5000" in rn.frames[tick]:
        seen_at = tick - 6
        break
check("new car appears within 3 exports", seen_at is not None and seen_at <= 3, "after %s export(s)" % seen_at)
# the tick after a world change re-finds everything (no stale GM): destroy the game mode object and tick
sys.exit(1 if fails else 0)
