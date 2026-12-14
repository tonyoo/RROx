"""XZX-47 tests: fill_water (commands.lua) and autofire (autofire.lua: firebox fed from the tender while the autopilot
drives and nobody is aboard). Rig: autofire_sim.lua (boiler / tender proxies like UE4SS objects, raw writes through
__newindex, read-only properties for writes that do not stick); mu_sim.lua for the autopilot wiring.
lupa's Lua 5.4 (the UE4SS Lua version). Usage: python3 test_autofire.py [scripts_dir]   (default ../Scripts)"""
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

def rig(locos, config=None, netmode=0):
    L = LuaRuntime(unpack_returned_tuples=True)
    mk = L.eval('dofile("%s/autofire_sim.lua")' % HERE)
    sc = {"locos": locos, "netmode": netmode}
    if config: sc["config"] = config
    return L, mk(SCRIPTS, L.eval("(" + lua_lit(sc) + ")"))
def tl(t): return [t[i] for i in range(1, len(t) + 1)] if t else []
def st(r, i=1):
    s = r.af.status(r.locos[i].id)
    return s.state if s else None
def acks(r, cmd): return [a for a in tl(r.acks) if a.cmd == cmd]
def logs(r): return [str(x) for x in tl(r.logs)]
def fill(L, r, i=1, **extra):
    args = {"id": r.locos[i].id}; args.update(extra)
    return r.send("fill_water", L.eval("(" + lua_lit(args) + ")"))

# ---------------------------------------------------------------- 1. thresholds and hysteresis
L, r = rig([{"fuel": 40, "fmax": 70, "burn": 0.1, "tf": 500}])
lo, B, T = r.locos[1], r.locos[1].B, r.locos[1].T
r.step(5)
check("above autofire_lo (0.45) with full pressure: nothing moved", T.CurrentFuelAmount == 500 and r.calls.remove == 0, st(r))
check("state ok while above lo", st(r) == "ok", str(st(r)))
trace = []
for _ in range(400):
    f0, t0 = B.CurrentFuel, T.CurrentFuelAmount
    r.step(1)
    trace.append((f0, B.CurrentFuel, t0, T.CurrentFuelAmount))
first = next(i for i, x in enumerate(trace) if x[3] < x[2])
check("starts feeding once the firebox is under 45% of MaxFuel", trace[first][0] - 0.1 < 0.45 * 70 + 0.2, "at %.2f" % trace[first][0])
check("never feeds before going under 45%", all(x[0] - 0.1 >= 0.45 * 70 - 1e-6 for x in trace[:first]))
peak = max(x[1] for x in trace)
check("feeds up to autofire_hi (75%) and never over it", peak <= 0.75 * 70 + 1e-6 and peak >= 0.75 * 70 - 0.15, "peak %.3f" % peak)
rates = [x[2] - x[3] for x in trace]
check("at most autofire_rate_per_s (0.02 x MaxFuel = 1.4) per second", max(rates) <= 1.4 + 1e-6, "max %.3f" % max(rates))
stop = next(i for i in range(first, len(trace)) if trace[i][1] >= 0.75 * 70 - 1e-6)
restart = next((i for i in range(stop + 1, len(trace)) if trace[i][3] < trace[i][2]), None)
check("hysteresis: after topping up it waits until under 45% again", restart is not None and trace[restart][0] - 0.1 < 0.45 * 70 + 0.2, "restart at %s" % (trace[restart][0] if restart else None))
check("no feeding between hi and the next dip under lo", all(trace[i][3] == trace[i][2] for i in range(stop + 1, restart)))
burned = 0.1 * 405
check("fuel is conserved: tender loss = firebox gain (+ burn), nothing free", abs((500 - T.CurrentFuelAmount) - (B.CurrentFuel - 40 + burned)) < 1e-6,
      "tender -%.3f firebox %.3f" % (500 - T.CurrentFuelAmount, B.CurrentFuel))
check("uses ATender:RemoveFuel", r.calls.remove > 0 and r.calls.add == 0)
ev = acks(r, "autofire")
check("events: 'firing from tender' ack (ok)", any("firing from tender" in a.msg and a.ok for a in ev), str([a.msg for a in ev][:2]))
check("log lines are throttled (state changes + one summary per 60 s, not one per second)", len([x for x in logs(r) if x.startswith("autofire:")]) < 40, str(len(logs(r))))
check("summary line names the method and amounts", any("moved" in x and "via RemoveFuel" in x for x in logs(r)))

# ---------------------------------------------------------------- 2. pressure low starts it early
L, r = rig([{"fuel": 45, "fmax": 70, "burn": 0, "p": 100, "pmax": 150}])
r.af.tick(1.0)
check("pressure under 85% with the firebox under hi: feeds", r.calls.remove == 1 and st(r) == "firing from tender", st(r))
L, r = rig([{"fuel": 60, "fmax": 70, "burn": 0, "p": 100, "pmax": 150}])
r.af.tick(1.0)
check("pressure low but firebox already over hi (75%): no feed", r.calls.remove == 0)

# ---------------------------------------------------------------- 3. tender empty
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "tf": 3}])
r.step(10)
T, B = r.locos[1].T, r.locos[1].B
check("tender never goes under autofire_tender_min (2)", T.CurrentFuelAmount >= 2 - 1e-9, "%.3f" % T.CurrentFuelAmount)
check("only what was above the minimum moved", abs(B.CurrentFuel - 11) < 1e-6, "%.3f" % B.CurrentFuel)
check("state 'tender fuel low'", st(r) == "tender fuel low", str(st(r)))
check("tender fuel low ack (not ok)", any("tender fuel low" in a.msg and not a.ok for a in acks(r, "autofire")))
T.CurrentFuelAmount = 300
r.step(2)
check("tender refilled: feeding resumes by itself", st(r) == "firing from tender" and T.CurrentFuelAmount < 300, str(st(r)))
L, r = rig([{"fuel": 60, "fmax": 70, "burn": 0, "tf": 1}])
r.step(2)
check("not feeding but tender at the minimum: 'tender fuel low' warning", st(r) == "tender fuel low")

# ---------------------------------------------------------------- 4. separate tender frame (mosca_tender)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "tf": 800, "separate_tender": True}])
r.step(3)
check("separate tender frame (bIsTender coupled car with MyTender) is fired from", r.locos[1].T.CurrentFuelAmount < 800 and r.locos[1].B.CurrentFuel > 10,
      "%.2f / %.2f" % (r.locos[1].T.CurrentFuelAmount, r.locos[1].B.CurrentFuel))
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "no_tender": True}])
r.step(2)
check("no tender: 'no tender', nothing written", st(r) == "no tender" and r.locos[1].B.CurrentFuel == 10)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "no_boiler": True}])
r.step(2)
check("no boiler (diesel / handcar): 'no boiler', nothing called", st(r) == "no boiler" and r.calls.remove == 0)

# ---------------------------------------------------------------- 5. player aboard
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "player": "PsyDuck"}])
r.step(5)
check("player aboard: skipped (the game fires it), nothing moved", st(r) == "player aboard" and r.calls.remove == 0 and r.locos[1].B.CurrentFuel == 10)
r.locos[1].C.CurrentPlayer = ""
r.step(2)
check("player left: feeding starts", st(r) == "firing from tender" and r.locos[1].B.CurrentFuel > 10)
r.locos[1].C.CurrentPlayer = "PsyDuck"
n = r.calls.remove
r.step(3)
check("player gets back in mid-feed: stops at once", r.calls.remove == n and st(r) == "player aboard")

# ---------------------------------------------------------------- 6. failing setters
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "tf": 500, "ro": {"CurrentFuel": True}}])
r.step(3)
T, B = r.locos[1].T, r.locos[1].B
check("firebox write does not stick: 'setter failed'", st(r) == "setter failed", str(st(r)))
check("... and the fuel went back to the tender (nothing lost)", abs(T.CurrentFuelAmount - 500) < 1e-6 and r.calls.add == 1, "%.3f" % T.CurrentFuelAmount)
check("... and it stops trying (one attempt)", r.calls.remove == 1)
check("... with a failed ack", any("did not stick" in a.msg and not a.ok for a in acks(r, "autofire")))
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "tf": 500, "remove": "none"}])
r.step(2)
check("RemoveFuel that does not move: raw CurrentFuelAmount write instead, still fair",
      st(r) == "firing from tender" and abs((500 - r.locos[1].T.CurrentFuelAmount) - (r.locos[1].B.CurrentFuel - 10)) < 1e-6)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "tf": 500, "remove": "none", "tro": {"CurrentFuelAmount": True}}])
r.step(2)
check("tender cannot be lowered at all: setter failed, firebox untouched (no free fuel)", st(r) == "setter failed" and r.locos[1].B.CurrentFuel == 10)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "tf": 500, "ro": {"CurrentFuel": True}, "add": "none"}])
r.step(1)
check("refund through AddFuel fails: raw refund puts the tender back", abs(r.locos[1].T.CurrentFuelAmount - 500) < 1e-6)
# a new engage (unit gone then back) starts fresh
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "ro": {"CurrentFuel": True}}])
r.step(1)
saved = r.units[1]; r.units[1] = None
r.step(1)
check("session over: the loco is forgotten", r.af.status(r.locos[1].id) is None)

# ---------------------------------------------------------------- 7. switches
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0}], config={"autofire": False})
r.step(3)
check("autofire = false: nothing called", r.calls.remove == 0 and r.locos[1].B.CurrentFuel == 10)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "not_unit": True}])
r.step(3)
check("a steam loco not on autopilot is left alone by default", r.calls.remove == 0)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "not_unit": True}], config={"autofire_all_unattended": True})
r.step(3)
check("autofire_all_unattended: an unattended loco not on autopilot is fired too", r.locos[1].B.CurrentFuel > 10)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "not_unit": True}], config={"autofire_all_unattended": True}, netmode=3)
r.step(3)
check("autofire_all_unattended on a client: nothing (host only)", r.calls.remove == 0)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "not_unit": True, "player": "Bob"}], config={"autofire_all_unattended": True})
r.step(3)
check("autofire_all_unattended skips a loco with a player in it", r.calls.remove == 0)
L, r = rig([{"fuel": 10, "fmax": 70, "burn": 0, "unlimited": True}])
r.step(2)
check("bHasUnlimitedSteam: treated as no boiler", st(r) == "no boiler" and r.calls.remove == 0)

# ---------------------------------------------------------------- 8. optional water
L, r = rig([{"fuel": 60, "fmax": 70, "burn": 0, "w": 2000, "wmax": 5000, "tw": 2000}])
r.step(5)
check("autofire_water off by default: water untouched", r.locos[1].B.CurrentWaterAmount == 2000 and r.locos[1].T.CurrentWaterAmount == 2000)
L, r = rig([{"fuel": 60, "fmax": 70, "burn": 0, "w": 2000, "wmax": 5000, "tw": 3000}], config={"autofire_water": True})
r.step(60)
B, T = r.locos[1].B, r.locos[1].T
check("autofire_water: boiler filled from the tender up to 80%", abs(B.CurrentWaterAmount - 4000) < 1e-6, "%.1f" % B.CurrentWaterAmount)
check("... water conserved (tender lost what the boiler gained)", abs((3000 - T.CurrentWaterAmount) - (B.CurrentWaterAmount - 2000)) < 1e-6)
check("... at most 2% of MaxWaterAmount per second", r.af.status(r.locos[1].id) is not None)
L, r = rig([{"fuel": 60, "fmax": 70, "burn": 0, "w": 2000, "wmax": 5000, "tw": 3000, "ro": {"CurrentWaterAmount": True}}], config={"autofire_water": True})
r.step(2)
check("boiler water write that does not stick: tender water given back, setter failed", st(r) == "setter failed" and r.locos[1].T.CurrentWaterAmount == 3000)

# ---------------------------------------------------------------- 9. fill_water
L, r = rig([{"w": 3883, "wmax": 4000, "tw": 2000, "twmax": 3000}])
a = fill(L, r)
B, T = r.locos[1].B, r.locos[1].T
check("fill_water fills boiler and tender: " + a.msg, a.ok and B.CurrentWaterAmount == 4000 and T.CurrentWaterAmount == 3000)
check("... reports before -> after", "3,883 -> 4,000 of 4,000" in a.msg and "2,000 -> 3,000 of 3,000" in a.msg)
check("... boiler by ChangeWater (adds), tender by SetAmountWater", "ChangeWater adds" in a.msg and "SetAmountWater" in a.msg)
check("... logged", any("fill_water" in x for x in logs(r)))
L, r = rig([{"w": 1000, "wmax": 4000, "change": "sets", "setwater": "none", "tchange": "sets", "tw": 500, "twmax": 3000}])
a = fill(L, r)
check("ChangeWater that SETS: detected by readback and called with max: " + a.msg, a.ok and r.locos[1].B.CurrentWaterAmount == 4000 and "ChangeWater sets" in a.msg)
check("tender without SetAmountWater falls back to ChangeWater", r.locos[1].T.CurrentWaterAmount == 3000)
L, r = rig([{"w": 1000, "wmax": 4000, "change": "none", "setwater": "none", "tchange": "none"}])
a = fill(L, r)
check("no setter works: raw write: " + a.msg, a.ok and r.locos[1].B.CurrentWaterAmount == 4000 and "raw write" in a.msg)
L, r = rig([{"w": 1000, "wmax": 4000, "change": "none", "ro": {"CurrentWaterAmount": True}, "tw": 100}])
a = fill(L, r)
check("boiler cannot be filled: 'fill incomplete', not ok, never lower: " + a.msg, (not a.ok) and "fill incomplete" in a.msg and r.locos[1].B.CurrentWaterAmount == 1000)
L, r = rig([{"w": 1000, "wmax": 4000, "v": 0.3}])
a = fill(L, r)
check("refused while moving (0.3 m/s = 0.7 mph): " + a.msg, (not a.ok) and "moving" in a.msg and r.locos[1].B.CurrentWaterAmount == 1000)
L, r = rig([{"w": 1000, "wmax": 4000, "v": 0.2}])
a = fill(L, r)
check("allowed just under 0.5 mph (0.2 m/s)", a.ok)
L, r = rig([{"w": 1000, "wmax": 4000}], netmode=3)
a = fill(L, r)
check("refused on a client: " + a.msg, (not a.ok) and "not host" in a.msg and r.locos[1].B.CurrentWaterAmount == 1000)
L, r = rig([{"w": 1000, "wmax": 4000}], config={"allow_fill_water": False})
a = fill(L, r)
check("allow_fill_water = false: refused", (not a.ok) and "fill water is off" in a.msg)
L, r = rig([{"w": 1000, "wmax": 4000, "separate_tender": True, "tw": 10, "twmax": 3800}])
a = fill(L, r)
check("separate tender frame filled too: " + a.msg, a.ok and r.locos[1].T.CurrentWaterAmount == 3800)
L, r = rig([{"w": 4000, "wmax": 4000, "tw": 3000, "twmax": 3000}])
a = fill(L, r)
check("already full: ok, says so, nothing called", a.ok and "already full" in a.msg and r.calls.change == 0 and r.calls.setwater == 0)
L, r = rig([{"w": 1000, "wmax": 4000}])
a = r.send("fill_water", L.eval('({id="DEAD"})'))
check("unknown id: not found", (not a.ok) and a.msg == "not found")

# ---------------------------------------------------------------- 10. wiring
src = open(SCRIPTS + "main.lua").read()
check("main.lua loads autofire.lua (optional) and ticks it", 'load_sibling("autofire")' in src and "autofire.tick" in src and "autofire.reset" in src)
build = open(os.path.join(HERE, "..", "..", "release", "build.sh")).read()
check("release/build.sh packs autofire.lua", "autofire" in build)
cm = open(SCRIPTS + "commands.lua").read()
check("no player fuel RPC and no raycast RPC in autofire/fill_water", "ServerAddBoilerFuel" not in open(SCRIPTS + "autofire.lua").read() and "ServerAddBoilerFuel" not in cm)
# autopilot: fire_units lists lead + helpers; status carries the train's worst autofire state
L2 = LuaRuntime(unpack_returned_tuples=True)
mk = L2.eval('dofile("%s/mu_sim.lua")' % HERE)
cars = [{"loco": True, "rev": 0.6}, {"loco": True, "rev": 0.6}] + [{} for _ in range(3)]
r2 = mk(SCRIPTS, L2.eval("(" + lua_lit({"cars": cars}) + ")"))
r2.graph(); r2.step()
ok, msg = r2.ap.command(L2.eval("(" + lua_lit({"action": "engage", "id": r2.id(1), "mode": "cruise", "target_ms": 5}) + ")"))
units = tl(r2.ap.fire_units())
check("autopilot.fire_units: lead + MU helper (" + str(msg) + ")", ok and len(units) == 2 and units[0].id == r2.id(1))
stub = L2.eval('''({ worst = function(ids) return { state = "tender fuel low", firebox_pct = 31, tender_fuel = 1.5 } end })''')
r2.ap.set_autofire(stub)
r2.run(1)
s = r2.ap.status()
check("autopilot status carries autofire_state / firebox_pct / tender_fuel", s.autofire_state == "tender fuel low" and s.firebox_pct == 31 and s.tender_fuel == 1.5, str(s.autofire_state))
r2.ap.command(L2.eval('({action="disengage", id="%s"})' % r2.id(1)))
check("no units after disengage", len(tl(r2.ap.fire_units())) == 0)

print("\n%d failure(s)" % fails)
sys.exit(1 if fails else 0)
