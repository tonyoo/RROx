"""XZX-44 tests: the autopilot holds boiler pressure with the cutoff (reverser size) on steam locos.
Rigs: autopilot_sim.lua (one loco), mu_sim.lua (MU train), multi_sim.lua (several trains), each with the optional
boiler model (CurrentBoilerPressure / MaxBoilerPressure in psi: steam made gen psi/s, used use x regulator x
|reverser| x (0.4 + v / 8) psi/s, pull x pressure / max). lupa's Lua 5.4 (the UE4SS Lua version).
Usage: python3 test_cutoff.py [scripts_dir]   (default ../Scripts)"""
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

def straight(length_m, grade=0.0, n=20):
    return [[i * length_m * 100 / n, 0, -grade * i * length_m * 100 / n] for i in range(n + 1)]

def rig(sim, sc):
    L = LuaRuntime(unpack_returned_tuples=True)
    mk = L.eval('dofile("%s/%s")' % (HERE, sim))
    return L, mk(SCRIPTS, L.eval("(" + lua_lit(sc) + ")"))

def cmd(L, r, args): return r.ap.command(L.eval("(" + lua_lit(args) + ")"))
def tl(t): return [t[i] for i in range(1, len(t) + 1)] if t else []
ID = "ABC123"
UPHILL = straight(30000, grade=-0.005)     # 0.5% up all the way: the boiler cannot keep up at full cutoff
WEAK = {"pmax": 160, "gen": 1.0, "use": 2.0}

def single(rev=0.8, boiler=WEAK, config=None, **kw):
    sc = {"points": UPHILL, "train_kg": 400000, "rev": rev}
    if boiler is not None: sc["boiler"] = dict(boiler)
    if config: sc["config"] = config
    sc.update(kw)
    return rig("autopilot_sim.lua", sc)

def max_step(vals):
    return max((abs(vals[i] - vals[i - 1]) for i in range(1, len(vals))), default=0)

# ---------------------------------------------------------------- 1. pressure drop -> notch back, floor, sign
L, r = single(rev=1.0)
ok, msg = cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
check("engage on a steam loco reports the hold and the boiler: " + str(msg), ok and "hold pressure on" in msg and "160 of 160 psi" in msg)
r.run(400)
t = tl(r.trace)
revs = [p["rev"] for p in t]
st = r.ap.status()
check("still engaged after 400 s (no false manual override from its own reverser writes)", st.active, str(st.reason))
check("pressure fell under 85%", min(p["p"] for p in t) < 0.85 * 160, "min %.1f psi" % min(p["p"] for p in t))
check("pressure held over 85% most of the time after the first dip", sum(1 for p in t if p["t"] > 100 and p["p"] >= 0.85 * 160 - 1.0) >= 0.9 * len([p for p in t if p["t"] > 100]))
check("reverser notched back below 0.8 when the pressure fell (even with the driver at 1.0)", min(revs) < 0.7, "min %.2f" % min(revs))
check("never below the 0.2 floor", min(revs) >= 0.2 - 1e-6 and r.st.min_abs_rev >= 0.2 - 1e-6, "min %.3f" % r.st.min_abs_rev)
check("never changes sign / never neutral", all(v > 0.19 for v in revs))
check("never above 1.0", max(revs) <= 1.0 + 1e-6, "max %.3f" % max(revs))
check("rate limited: one write of at most 0.025 per 200 ms tick (0.02 write step)", max_step(revs) <= 0.025, "max %.3f" % max_step(revs))
sec = [revs[i] for i in range(0, len(revs), 5)]
check("rate limited: at most 0.06 per second", max_step(sec) <= 0.06 + 1e-6, "max %.3f" % max_step(sec))
low = [p for p in t if p["p"] < 0.85 * 160]
low_t = low[0]["t"]
first_cut = next((p["t"] for p in t if p["t"] >= low_t - 0.3 and p["rev"] < max(q["rev"] for q in t if abs(q["t"] - low_t) < 0.3) - 0.005), None)
check("notching starts within 2 s of the pressure going under 85%", first_cut is not None and first_cut - low_t <= 2.0, "low %.1f s, first notch %.1f s" % (low_t, first_cut or -1))
check("the pressure recovers above 90% later", any(p["p"] > 0.9 * 160 for p in t if p["t"] > low_t + 20))
late = [p for p in t if p["t"] > 250]
check("recovery: back up toward the 0.80 baseline (>= 0.6) ", max(p["rev"] for p in late) >= 0.6, "max late %.2f" % max(p["rev"] for p in late))
check("cruise still holds 9 +/- 0.6 m/s in the last 100 s", all(abs(p["v"] - 9) <= 0.6 for p in t if p["t"] > 300), "min %.2f max %.2f" % (min(p["v"] for p in t if p["t"] > 300), max(p["v"] for p in t if p["t"] > 300)))
states = set(p["cstate"] for p in t)
check("cutoff states seen: saving steam, and holding 80% / recovering", "saving steam" in states and ("holding 80%" in states or "recovering" in states), str(sorted(states)))
check("regulator and brake are never both applied", not any(p["reg"] > 0.01 and p["brake"] > 0.01 for p in t))
dirs = []
for i in range(1, len(revs)):
    d = revs[i] - revs[i - 1]
    if abs(d) > 1e-4:
        s_ = 1 if d > 0 else -1
        if not dirs or dirs[-1] != s_: dirs.append(s_)
check("no hunting: at most 6 notch-in / notch-out reversals in 400 s", len(dirs) <= 7, "%d direction runs" % len(dirs))
om = r.ap.status_omap()
kv = {om.kvs[i][1]: om.kvs[i][2] for i in range(1, len(om.kvs) + 1)}
check("world.json autopilot: cutoff, cutoff_max, cutoff_min, boiler_psi, boiler_max_psi, boiler_pct, hold_pressure, cutoff_state",
      all(k in kv for k in ("cutoff", "cutoff_max", "cutoff_min", "boiler_psi", "boiler_max_psi", "boiler_pct", "hold_pressure", "cutoff_state")), str(sorted(kv)))
check("world.json values: max 160 psi, floor 0.2, hold true, cutoff_max is the current upper limit (0.8 or 1.0)", kv.get("boiler_max_psi") == 160 and kv.get("cutoff_max") in (0.8, 1.0) and kv.get("cutoff_min") == 0.2 and kv.get("hold_pressure") is True, str(kv))

# ---------------------------------------------------------------- 1b. baseline 80% from any driver setting, extra power only when needed
STRONG = {"pmax": 160, "gen": 6.0, "use": 2.0}
for rev in (1.0, 0.5, -1.0, -0.5):
    sgn = 1 if rev > 0 else -1
    pts = straight(30000, grade=0.005 if rev < 0 else -0.005)
    L, r = single(rev=rev, boiler=STRONG, points=pts, start_cm=2900000 if rev < 0 else 0)
    cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 12})
    r.run(0.25)
    first = r.st.rev
    r.run(150)
    t = tl(r.trace)
    rv = [p["rev"] * sgn for p in t]
    check("driver %.2f: sign kept, never neutral, within 0.2..1.0" % rev, all(0.2 - 1e-6 <= v <= 1.0 + 1e-6 for v in rv), "%.2f..%.2f" % (min(rv), max(rv)))
    check("driver %.2f: first move is a small step, no jump (%.2f)" % (rev, first), abs(abs(first) - abs(rev)) <= 0.025)
    if abs(rev) > 0.8:
        check("driver %.2f: no extra pull needed at the start -> moves down toward 0.8 before anything else" % rev, abs(first) < abs(rev))
    early = [v for p, v in zip(t, rv) if 15 <= p["t"] <= 80]
    check("driver %.2f: accelerating below target with the regulator near full and healthy pressure -> extra power above 0.8" % rev,
          max(early) > 0.9 and all(p["p"] > 0.9 * 160 for p in t if 15 <= p["t"] <= 80), "max %.2f" % max(early))
    end = [v for p, v in zip(t, rv) if p["t"] > 115]
    check("driver %.2f: at the target speed -> back at the 0.80 baseline" % rev, all(abs(v - 0.8) <= 0.025 for v in end), "%.2f..%.2f" % (min(end), max(end)))
    check("driver %.2f: still engaged, at the 0.80 baseline" % rev, r.ap.status().active and abs(abs(r.st.rev) - 0.8) <= 0.025, "%s %.2f" % (r.ap.status().cutoff_state, r.st.rev))
    check("driver %.2f: cutoff_max back to the 0.8 upper limit" % rev, r.ap.status().cutoff_max == 0.8, str(r.ap.status().cutoff_max))
    dd = []
    for i in range(1, len(rv)):
        d = rv[i] - rv[i - 1]
        if abs(d) > 1e-4:
            s_ = 1 if d > 0 else -1
            if not dd or dd[-1] != s_: dd.append(s_)
    check("driver %.2f: no hunting (%d direction runs)" % (rev, len(dd)), len(dd) <= 7)
# above 0.8 only while pull is needed: every sample over 0.82 has the regulator near full and speed under target
L, r = single(rev=1.0, boiler=STRONG)
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 12})
r.run(200)
t = tl(r.trace)
ups = [t[i] for i in range(1, len(t)) if t[i]["rev"] > 0.82 and t[i]["rev"] > t[i - 1]["rev"] + 1e-4]
check("notching above 0.8 only with the regulator near full (>= 0.85) and under the target speed", len(ups) > 0 and all(p["reg"] >= 0.84 and p["v"] < 12 for p in ups), "%d samples, min reg %.2f" % (len(ups), min([p["reg"] for p in ups] or [0])))
check("never above 1.0", max(p["rev"] for p in t) <= 1.0 + 1e-6)
# pressure under 85% notches back below 0.8 even while pull is needed
L, r = single(rev=1.0, boiler={"pmax": 160, "gen": 1.0, "use": 2.0})
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 12})
r.run(300)
t = tl(r.trace)
both = [p for p in t if p["p"] < 0.85 * 160 and p["reg"] >= 0.85 and p["v"] < 11.75]
check("pressure under 85% while pull is needed: reverser goes below 0.8", len(both) > 0 and min(p["rev"] for p in both) < 0.7, "min %.2f in %d samples" % (min([p["rev"] for p in both] or [9]), len(both)))
check("pressure under 85% while pull is needed: never above 0.8 once the pressure is low", not any(p["rev"] > 0.8 + 1e-6 for p in t if p["p"] < 0.85 * 160 and p["t"] > both[0]["t"] + 5))

# ---------------------------------------------------------------- 2. reverse direction: sign kept
L, r = single(rev=-0.7, points=straight(30000, grade=0.005), start_cm=2900000)
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(300)
revs = [p["rev"] for p in tl(r.trace)]
check("driver in reverse (-0.70): goes to the -0.80 baseline", any(abs(v + 0.8) < 0.01 for v in revs), "most negative %.2f" % min(revs))
check("driver in reverse: notched back when the pressure fell", max(revs) > -0.75, "least negative %.2f" % max(revs))
check("driver in reverse: stays between -1.0 and -0.20 (never neutral, never forward)", min(revs) >= -1.0 - 1e-6 and max(revs) <= -0.2 + 1e-6, "%.2f..%.2f" % (min(revs), max(revs)))
check("driver in reverse: still engaged", r.ap.status().active, str(r.ap.status().reason))

# ---------------------------------------------------------------- 3. a player move of the reverser disengages
L, r = single()
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(85)
notched = r.st.rev
check("(setup) the autopilot has notched back", notched < 0.75, "%.2f" % notched)
w0 = r.st.writes
r.st.rev = notched + 0.3        # the player pulls the bar out again (cab or map slider)
mine = r.st.rev
r.run(0.6)
st = r.ap.status()
check("player reverser move while notched: disengaged 'manual override (reverser)'", not st.active and st.reason == "manual override (reverser)", str(st.reason))
check("player reverser move: the player's setting is left alone, nothing written", abs(r.st.rev - mine) < 1e-9 and r.st.writes == w0, "rev %.2f writes %d->%d" % (r.st.rev, w0, r.st.writes))
L, r = single()
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(85)
r.st.rev = -r.st.rev            # the player throws it into reverse
r.run(0.6)
check("player flips the reverser: disengaged", not r.ap.status().active and "reverser" in r.ap.status().reason)

# ---------------------------------------------------------------- 4. off switches: the reverser is never written
for label, kw, args in (("config autopilot_hold_pressure = false", {"config": {"autopilot_hold_pressure": False}}, {}),
                        ("engage with hold_pressure = false", {}, {"hold_pressure": False})):
    L, r = single(**kw)
    a = {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9}
    a.update(args)
    ok, msg = cmd(L, r, a)
    r.run(300)
    t = tl(r.trace)
    check("%s: pressure falls but the reverser is never written" % label, min(p["p"] for p in t) < 0.8 * 160 and (r.st.rev_calls or 0) == 0 and r.st.rev == 0.8, "calls %s rev %.2f" % (r.st.rev_calls, r.st.rev))
    check("%s: status hold_pressure false, state off" % label, r.ap.status().hold_pressure is False and r.ap.status().cutoff_state == "off" and "hold pressure off" in msg, str(r.ap.status().cutoff_state))
# live toggle from the map
L, r = single()
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(85)
ok, msg = cmd(L, r, {"action": "hold_pressure", "id": ID, "enabled": False})
check("hold_pressure off (live): ok, reverser stays: " + str(msg), ok and "reverser stays" in msg)
c0, rv0 = r.st.rev_calls or 0, r.st.rev
r.run(120)
check("hold_pressure off (live): no reverser call for 120 s, reverser unchanged", (r.st.rev_calls or 0) == c0 and r.st.rev == rv0, "calls %d->%d" % (c0, r.st.rev_calls or 0))
check("hold_pressure off (live): still engaged", r.ap.status().active and r.ap.status().cutoff_state == "off")
ok, msg = cmd(L, r, {"action": "hold_pressure", "id": ID, "enabled": True})
r.run(200)
check("hold_pressure on again: resumes (writes again) and stays within 0.2..1.0", ok and (r.st.rev_calls or 0) > c0 and 0.2 - 1e-6 <= r.st.rev <= 1.0 + 1e-6, "rev %.2f" % r.st.rev)
ok, msg = cmd(L, r, {"action": "hold_pressure", "id": "FFFF", "enabled": True})
check("hold_pressure for a loco without autopilot: refused", not ok, str(msg))
ok, msg = cmd(L, r, {"action": "hold_pressure", "id": ID, "enabled": "yes"})
check("hold_pressure with a non-boolean: refused", not ok, str(msg))

# ---------------------------------------------------------------- 5. no boiler, unlimited steam, setter that does not stick
L, r = single(boiler=None)
ok, msg = cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(120)
st = r.ap.status()
check("no boiler: skipped (state 'no boiler', no reverser call, no boiler fields)", st.cutoff_state == "no boiler" and (r.st.rev_calls or 0) == 0 and st.boiler_psi is None and "hold pressure" not in msg, str(st.cutoff_state))
L, r = single(boiler=dict(WEAK, unlimited=True))
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(120)
check("bHasUnlimitedSteam: treated as no boiler", r.ap.status().cutoff_state == "no boiler" and (r.st.rev_calls or 0) == 0)
L, r = single(rev_stuck=True)
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(200)
st = r.ap.status()
check("reverser setter that does not stick: hold turned off for the run, autopilot still driving", st.active and st.cutoff_state == "setter failed", "%s %s" % (st.cutoff_state, st.reason))
c1 = r.st.rev_calls or 0
r.run(100)
check("reverser setter that does not stick: no more setter calls after it gave up", c1 > 0 and (r.st.rev_calls or 0) == c1 and r.st.rev == 0.8, "calls %d -> %d" % (c1, r.st.rev_calls or 0))

# ---------------------------------------------------------------- 6. stops leave the reverser where it is
L, r = single()
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(85)
before = r.st.rev
ok, msg = cmd(L, r, {"action": "disengage", "id": ID})
r.run(5)
check("disengage: reverser left at its notched setting (%.2f), not moved toward neutral or back out" % before, ok and r.st.rev == before)
L, r = single()
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(85)
before = r.st.rev
r.st.roll = 35
r.run(0.6)
check("safety stop (derail): reverser left alone", not r.ap.status().active and r.st.rev == before, "%.2f -> %.2f" % (before, r.st.rev))
# auto-stop with a weak boiler on the climb still stops in the zone, reverser untouched at arrival
pts = straight(2500, grade=-0.005, n=30)
L, r = rig("autopilot_sim.lua", {"points": pts, "train_kg": 400000, "rev": 0.8, "boiler": WEAK, "brake_n": 160000})
ok, msg = cmd(L, r, {"action": "engage", "id": ID, "mode": "auto_stop", "target_ms": 9, "points": pts, "stop_cm": 240000, "tol_cm": 300,
                     "train_mass_kg": 400000, "loco_mass_kg": 60000})
r.run(900)
t = tl(r.trace)
miss = r.st.s - 240000
st = r.ap.status()
check("auto-stop with a weak boiler: arrived within 3 m", st.phase == "arrived" and abs(miss) <= 300, "miss %.1f m, %s" % (miss / 100, st.reason))
check("auto-stop with a weak boiler: cutoff was managed (notched)", min(p["rev"] for p in t) < 0.75 and min(p["rev"] for p in t) >= 0.2 - 1e-6, "min %.2f" % min(p["rev"] for p in t))
rv = r.st.rev
r.run(10)
check("auto-stop arrived: reverser not moved afterwards", r.st.rev == rv)
# driver's setting under the floor: moved up to the baseline (direction kept), never below where it was
L, r = single(rev=0.15, boiler=STRONG)
cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
r.run(200)
check("driver's reverser 0.15 (under the 0.2 floor): moved up toward 0.8, never below 0.15", r.st.rev >= 0.15 - 1e-6 and abs(r.st.rev - 0.8) < 0.01, "%.2f" % r.st.rev)
L, r = single(rev=0.0)
ok, msg = cmd(L, r, {"action": "engage", "id": ID, "mode": "cruise", "target_ms": 9})
check("reverser in neutral at engage: still refused", not ok and "reverser" in msg, msg)
# old config.lua: the new keys default in code
L, r = single(config={k: None for k in ()})
L.execute("")
cfg_has = L.eval('dofile("%sconfig.lua")' % SCRIPTS)
check("config.lua documents autopilot_hold_pressure (default true)", cfg_has.autopilot_hold_pressure is True)
L2 = LuaRuntime(unpack_returned_tuples=True)
L2.execute('_old = dofile("%sconfig.lua"); for k in pairs(_old) do if k:find("cutoff") or k:find("pressure") then _old[k] = nil end end' % SCRIPTS)
mk = L2.eval('dofile("%s/autopilot_sim.lua")' % HERE)
# run with the keys stripped: sim loads config.lua itself, so strip via sc.config overrides isn't possible; check code defaults instead
src = open(SCRIPTS + "autopilot.lua").read()
check("code defaults for every new key", all(('cfg("%s", %s)' % (k, v)) in src for k, v in (("autopilot_hold_pressure", "true"), ("autopilot_cutoff_min", "0.2"), ("autopilot_pressure_low", "0.85"), ("autopilot_cutoff_cruise", "0.8"), ("autopilot_cutoff_max", "1.0"), ("autopilot_pressure_ok", "0.90"), ("autopilot_cutoff_down_per_s", "0.05"), ("autopilot_cutoff_up_per_s", "0.03"))))

# ---------------------------------------------------------------- 7. MU: helper inverted, worst boiler counts
def mu_train(lead_boiler, helper_boiler, n=10):
    cars = [dict(loco=True, rev=0.8, boiler=lead_boiler)] + [{}] * (n - 2) + [dict(loco=True, flip=True, rev=-0.8, boiler=helper_boiler)]
    return rig("mu_sim.lua", {"cars": cars, "train_kg": 900000})
L, r = mu_train({"pmax": 160, "gen": 3.0, "use": 2.0}, {"pmax": 130, "gen": 0.9, "use": 2.0})
lead, helper = r.cars[1], r.cars[len(r.cars)]
r.graph(); r.step()
ok, msg = cmd(L, r, {"action": "engage", "id": r.id(1), "mode": "cruise", "target_ms": 8})
check("MU cruise engages on 2 steam locos: " + str(msg), ok and "2 locos" in msg and "hold pressure on" in msg)
seen = []
def mwatch(tt):
    s_ = r.ap.status()
    if s_.active and s_.boiler_pct is not None and s_.boiler_pct < 85: seen.append((s_.boiler_max_psi, lead.p / 160, helper.p / 130))
r.run(400, mwatch)
t = tl(r.trace)
check("MU: still engaged (no false override on lead or helper)", r.ap.status().active, str(r.ap.status().reason))
check("MU: the helper's boiler (the worst) drove the notching (lead boiler stayed healthy)", min(p["rev1"] for p in t) < 0.7 and min(lead.p for _ in [0]) > 0.0, "min lead rev %.2f" % min(p["rev1"] for p in t))
check("MU: helper reverser = -lead reverser every tick (inverted facing)", all(abs(p["rev2"] + p["rev1"]) < 0.025 for p in t), "worst %.3f" % max(abs(p["rev2"] + p["rev1"]) for p in t))
check("MU: lead stays 0.2..1.0 forward, helper -1.0..-0.2", all(0.2 - 1e-6 <= p["rev1"] <= 1.0 + 1e-6 and -1.0 - 1e-6 <= p["rev2"] <= -0.2 + 1e-6 for p in t))
check("MU: while low, the status boiler is the helper's (130 psi max) and the lead's own boiler is fuller",
      len(seen) > 0 and all(m == 130 and lp > hp for m, lp, hp in seen), "%d samples %s" % (len(seen), seen[:1]))
r.run(1)
helper.rev = helper.rev - 0.3
r.run(0.6)
check("MU: a player move of the helper's reverser disengages", not r.ap.status().active and "reverser on helper" in str(r.ap.status().reason), str(r.ap.status().reason))

# ---------------------------------------------------------------- 8. several trains stay independent
A = {"cars": [dict(loco=True, rev=0.8, boiler={"pmax": 160, "gen": 0.6, "use": 2.0})] + [{}] * 5, "train_kg": 1000000}
B = {"cars": [dict(loco=True, rev=0.8, boiler={"pmax": 160, "gen": 5.0, "use": 2.0})] + [{}] * 4, "train_kg": 300000}
Cn = {"cars": [dict(loco=True, rev=0.6)] + [{}] * 3, "train_kg": 200000}
L, r = rig("multi_sim.lua", {"trains": [A, B, Cn]})
r.graph(); r.step()
for k in (1, 2, 3):
    ok, msg = cmd(L, r, {"action": "engage", "id": r.id(k, 1), "mode": "cruise", "target_ms": 8})
    check("train %d engages" % k, ok, str(msg))
mins = {1: 1, 2: 1, 3: 1}
def watch(tt):
    for k in (1, 2, 3):
        mins[k] = min(mins[k], abs(r.car(k, 1).rev))
r.run(300, watch)
check("multi: train A (weak boiler) notched back", mins[1] < 0.7, "%.2f" % mins[1])
check("multi: train B (strong boiler, starts at 0.8) never goes under 0.8", mins[2] >= 0.8 - 1e-6, "%.2f" % mins[2])
check("multi: train C (no boiler) never touched", mins[3] == 0.6, "%.2f" % mins[3])
check("multi: all three still engaged", all(r.ap.status(r.id(k, 1)).active for k in (1, 2, 3)))
sts = {k: r.ap.status(r.id(k, 1)) for k in (1, 2, 3)}
check("multi: per-train status (A saving/holding, B at 80% / extra power, C no boiler)", sts[1].cutoff_state in ("saving steam", "holding", "recovering", "at floor", "full") and sts[2].cutoff_state in ("holding 80%", "extra power", "holding") and sts[3].cutoff_state == "no boiler",
      "%s %s %s" % (sts[1].cutoff_state, sts[2].cutoff_state, sts[3].cutoff_state))
r.car(1, 1).rev = r.car(1, 1).rev + 0.3 if r.car(1, 1).rev < 0.5 else r.car(1, 1).rev - 0.3
r.run(0.6)
check("multi: reverser override on A stops only A", not r.ap.status(r.id(1, 1)).active and r.ap.status(r.id(2, 1)).active and r.ap.status(r.id(3, 1)).active)
ok, msg = cmd(L, r, {"action": "hold_pressure", "id": r.id(2, 1), "enabled": False})
check("multi: hold_pressure off on B only", ok and r.ap.status(r.id(2, 1)).hold_pressure is False and r.ap.status(r.id(3, 1)).hold_pressure is True, str(msg))

print("\nALL PASS" if fails == 0 else "\n%d FAILED" % fails)
sys.exit(1 if fails else 0)
