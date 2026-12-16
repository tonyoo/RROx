"""XZX-60 tests: teleport lands on the ground at the target, not at the player's current height.
Rig: teleport_sim.lua (mock players, tracks, industries, KismetSystemLibrary line trace), real commands.lua,
lupa's Lua 5.4 (the UE4SS Lua version).
Usage: python3 test_teleport.py [scripts_dir]   (default ../Scripts)"""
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

def rig(sc=None, ground=None):
    L = LuaRuntime(unpack_returned_tuples=True)
    mk = L.eval('dofile("%s/teleport_sim.lua")' % HERE)
    r = mk(SCRIPTS, L.eval("(" + lua_lit(sc or {}) + ")"))
    if ground: r.ground = None
    return L, r

def last(r):
    return r.acks[len(r.acks)]

# Terrain: flat at 1000 cm for x < 50000, a hill of 6000 cm beyond.
def hill(x, y): return 6000.0 if x >= 50000 else 1000.0

# 1. The old bug: player at z 1000 clicks the hill (ground 6000). Map sends z = player z (1000).
L = LuaRuntime(unpack_returned_tuples=True)
mk = L.eval('dofile("%s/teleport_sim.lua")' % HERE)
r = mk(SCRIPTS, L.table_from({}))
# set ground through Lua
L.execute("GROUND = function(x, y) if x >= 50000 then return 6000.0 else return 1000.0 end end")
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, ground = GROUND })"))
a = r.send("teleport", L.table_from({"x": 60000, "y": 0, "z": 1000}))
p = r.p1
check("trace: click on a hill 164 ft above the player lands 16 ft above the hill, not under it",
      a.ok and abs(p.z - 6500) < 1 and abs(p.x - 60000) < 1, "z=%.0f msg=%s" % (p.z, a.msg))
check("ack names the ground trace and uses feet", "ground trace" in a.msg and "ft" in a.msg, a.msg)

# 2. Trace missing: nearest track gives the ground.
L.execute("TRACKS = { { 58000, -2000, 6000, 62000, 2000, 6000 } }")
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, tracks = TRACKS, trace = 'missing' })"))
a = r.send("teleport", L.table_from({"x": 60000, "y": 300, "z": 1000}))
check("no KismetSystemLibrary: nearest track (10 ft away) gives the hill height", abs(r.p1.z - 6500) < 1, "z=%.0f msg=%s" % (r.p1.z, a.msg))

# 3. Trace errors: same fallback
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, tracks = TRACKS, trace = 'error' })"))
a = r.send("teleport", L.table_from({"x": 60000, "y": 300, "z": 1000}))
check("trace error is caught and falls back to known ground", a.ok and abs(r.p1.z - 6500) < 1, "z=%.0f msg=%s" % (r.p1.z, a.msg))

# 4. Trace finds nothing (no collision streamed), nothing known near: drop from above the highest known ground nearby
L.execute("FAR = { { 40000, 20000, 3000, 44000, 20000, 3000 }, { 80000, 10000, 9000, 84000, 10000, 9000 } }")
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, tracks = FAR, trace = 'none' })"))
a = r.send("teleport", L.table_from({"x": 60000, "y": 0, "z": 1000}))
check("no trace, nothing known within 98 ft: placed 49 ft above the highest known ground within 492 ft",
      abs(r.p1.z - (9000 + 1500)) < 1 and "dropping" in a.msg, "z=%.0f msg=%s" % (r.p1.z, a.msg))

# 5. Follow-up: placed by fallback, collision loads later, conductor fell under the ground -> lifted
L.execute("LATE = { on = false }; GROUND2 = function(x, y) if LATE.on then return GROUND(x, y) end return nil end")
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, tracks = TRACKS, ground = GROUND2 })"))
a = r.send("teleport", L.table_from({"x": 60000, "y": 300, "z": 1000}))
z_before = r.p1.z
r.p1.z = 2000.0   # fell through the hill
L.execute("LATE.on = true")
r.tick(12)
check("follow-up trace after the move lifts a conductor who ended up under the ground",
      abs(r.p1.z - 6500) < 1, "before=%.0f after=%.0f" % (z_before, r.p1.z))

# 6. Follow-up leaves a conductor standing on the ground alone
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, ground = GROUND })"))
r.send("teleport", L.table_from({"x": 60000, "y": 0, "z": 1000}))
r.p1.z = 6090.0   # standing, capsule centre ~3 ft above ground
n = len(r.moves)
r.tick(70)
check("follow-up does not move a conductor standing on the ground, and ends", len(r.moves) == n, "moves %d -> %d" % (n, len(r.moves)))

# 7. Local player: first player is someone else
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 }, { 100, 0, 1000, local_ = true } }, ground = GROUND })"))
a = r.send("teleport", L.table_from({"x": 1000, "y": 0, "z": 1000}))
check("multiplayer host: the locally controlled conductor moves, not the first player",
      len(r.moves) == 1 and r.moves[1].player == 2 and "locally controlled" in a.msg, a.msg)
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 }, { 100, 0, 1000, ctrl_local = true } }, ground = GROUND })"))
a = r.send("teleport", L.table_from({"x": 1000, "y": 0, "z": 1000}))
check("multiplayer host: local PlayerController picks its conductor", len(r.moves) == 1 and r.moves[1].player == 2, a.msg)

# 8. Map estimate used when trace fails and nothing is known nearby
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, trace = 'none' })"))
a = r.send("teleport", L.table_from({"x": 60000, "y": 0, "z": 1000, "ground_z": 6000}))
check("map ground_z hint used when the mod has no trace and nothing known", abs(r.p1.z - 6500) < 1, "z=%.0f msg=%s" % (r.p1.z, a.msg))

# 9. Old behaviour available with teleport_ground_check = false
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, ground = GROUND, config = { teleport_ground_check = false } })"))
a = r.send("teleport", L.table_from({"x": 60000, "y": 0, "z": 1000}))
check("teleport_ground_check = false keeps the old sent z + 500", abs(r.p1.z - 1500) < 1, "z=%.0f" % r.p1.z)

# 10. Frame / industry target uses the target's own height
L.execute("IND = { { 60000, 0, 5950 } }")
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, industries = IND, trace = 'none' })"))
a = r.send("teleport", L.table_from({"to": "industry", "id": "nope"}))
check("unknown target id refused", not a.ok, a.msg)

# 11. Bad coordinates still refused; z = 0 valid
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, ground = GROUND })"))
a = r.send("teleport", L.table_from({"x": 1, "y": 2}))
check("missing z refused", not a.ok and a.msg == "bad coordinates", a.msg)
a = r.send("teleport", L.table_from({"x": 0, "y": 0, "z": 0}))
check("coordinate 0 valid, flat ground: 16 ft above it", a.ok and abs(r.p1.z - 1500) < 1, "z=%.0f msg=%s" % (r.p1.z, a.msg))

# 12. Trace hits far below known ground: ignored
L.execute("DEEP = function(x, y) return -15000.0 end")
r = mk(SCRIPTS, L.eval("({ players = { { 0, 0, 1000 } }, tracks = TRACKS, ground = DEEP })"))
a = r.send("teleport", L.table_from({"x": 60000, "y": 300, "z": 1000}))
check("a trace hit far below the known ground is not trusted", abs(r.p1.z - 6500) < 1, "z=%.0f msg=%s" % (r.p1.z, a.msg))

print("\n%d failed" % fails)
sys.exit(1 if fails else 0)
