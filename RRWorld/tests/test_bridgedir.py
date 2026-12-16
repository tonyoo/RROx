r"""XZX-53: the bridge folder is %APPDATA%\RailLink. main.lua moves an older config.lua's
%APPDATA%\RROxBridge there and copies the files worth keeping on the first start (needs lupa)."""
import os, sys, json, time, tempfile, shutil
from lupa import LuaRuntime

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, "..", "Scripts")
fails = 0
def check(name, ok, extra=""):
    global fails
    print(("PASS " if ok else "FAIL ") + name + (" " + extra if extra else ""))
    if not ok: fails += 1

BOOT = r'''
local mdir, cfgdir = ...
LoopInGameThreadWithDelay = function(ms, fn) return 1 end
RegisterLoadMapPostHook = function() end
local real_getenv = os.getenv
os.getenv = function(k) if k == "APPDATA" then return mdir .. "/app" end return real_getenv(k) end
os.execute = function(c) os.execute = os.execute; return true end
print = function() end
FindAllOf = function() return nil end
local src = io.open(mdir .. "/S\\main.lua"):read("a")
load(src, "@" .. mdir .. "/S\\main.lua")()
'''

def setup(config_bridge=None):
    mdir = tempfile.mkdtemp()
    os.makedirs(mdir + "/S")
    for f in os.listdir(SCRIPTS):
        if f.endswith(".lua"): shutil.copy(os.path.join(SCRIPTS, f), mdir + "/S\\" + f)
    os.makedirs(mdir + "/app")
    if config_bridge:
        p = mdir + "/S\\config.lua"
        s = open(p, encoding="utf-8").read()
        s = s.replace('bridge_dir = appdata .. "\\\\RailLink",', 'bridge_dir = appdata .. "\\\\' + config_bridge + '",')
        open(p, "w", encoding="utf-8").write(s)
    return mdir

def boot(mdir):
    L = LuaRuntime(unpack_returned_tuples=True)
    L.execute(BOOT, mdir, None)
    tick = L.globals().RRWorld_GameTick
    if tick:
        for _ in range(3): tick()

def rd(p):
    p = os.path.join(os.path.dirname(p), os.path.basename(p))
    try: return open(p, "rb").read()
    except OSError: return None

def log_text(mdir):
    return (rd(mdir + "/S\\..\\RRWorld.log") or rd(mdir + "/RRWorld.log") or b"").decode("utf-8", "replace")

# 1. repo default config: writes %APPDATA%\RailLink
m = setup()
boot(m)
check("default config.lua: world.json goes to app\\RailLink", rd(m + "/app\\RailLink\\world.json") is not None)
check("default config.lua: nothing written to app\\RROxBridge", not os.path.exists(m + "/app\\RROxBridge"))

# 2. older config.lua naming RROxBridge, old folder with state: moved to RailLink, files copied, old untouched
m = setup("RROxBridge")
old = m + "/app\\RROxBridge"
os.makedirs(old)
seq = b'{"last_seen_id":1492,"last_done_id":1492,"event_seq":1764}'
open(old + "\\ipc_seq.json", "wb").write(seq)
inbox = ('{"v":1,"id":1492,"ts":%d,"cmd":"ping","args":{}}\n' % int(time.time())).encode()
open(old + "\\inbox.jsonl", "wb").write(inbox)
open(old + "\\hub.token", "wb").write(b"a" * 64)
open(old + "\\events.jsonl", "wb").write(b'{"seq":1764,"type":"ack"}\n')
open(old + "\\world.json", "wb").write(b'{"old":true}')
before = {n: rd(m + "/" + n) for n in os.listdir(m) if n.startswith("app\\RROxBridge\\")}
assert "app\\RROxBridge\\events.jsonl" in before, before
boot(m)
new = m + "/app\\RailLink"
check("old config.lua (RROxBridge): world.json now goes to app\\RailLink", rd(new + "\\world.json") is not None)
check("old config.lua: ipc_seq.json copied (ids keep climbing)", rd(new + "\\ipc_seq.json") is not None and b"1764" in rd(new + "\\ipc_seq.json"))
check("old config.lua: inbox.jsonl copied", rd(new + "\\inbox.jsonl") == inbox)
check("old config.lua: events.jsonl copied", rd(new + "\\events.jsonl") == before["app\\RROxBridge\\events.jsonl"])
check("old config.lua: old world.json not copied (freshness decides the folder)", rd(new + "\\world.json") != b'{"old":true}')
after = {n: rd(m + "/" + n) for n in os.listdir(m) if n.startswith("app\\RROxBridge\\")}
check("old folder left as it was", before == after, str(sorted(after)))
check("old config.lua not edited", b'RROxBridge' in rd(m + "/S\\config.lua"))

# 3. second start: new folder already has ipc_seq.json -> nothing copied over newer state
open(new + "\\ipc_seq.json", "wb").write(b'{"last_seen_id":2000,"last_done_id":2000,"event_seq":2000}')
open(new + "\\inbox.jsonl", "wb").write(b"")
boot(m)
check("later start: new ipc_seq.json kept", b"2000" in rd(new + "\\ipc_seq.json"))
check("later start: new inbox.jsonl not replaced by the old one", rd(new + "\\inbox.jsonl") == b"")

# 4. hub created the new folder first (hub.token only): still migrates, keeps the hub's token
m = setup("RROxBridge")
old = m + "/app\\RROxBridge"; new = m + "/app\\RailLink"
os.makedirs(old); os.makedirs(new)
open(old + "\\ipc_seq.json", "wb").write(seq)
open(old + "\\hub.token", "wb").write(b"b" * 64)
open(new + "\\hub.token", "wb").write(b"b" * 64)
boot(m)
check("new folder made by the hub first: ipc_seq.json still copied", rd(new + "\\ipc_seq.json") == seq)
check("hub.token kept", rd(new + "\\hub.token") == b"b" * 64)

# 5. a custom bridge_dir is left alone
m = setup("MyBridge")
boot(m)
check("custom bridge_dir MyBridge is used as set", rd(m + "/app\\MyBridge\\world.json") is not None)
check("custom bridge_dir: no RailLink folder made", not os.path.exists(m + "/app\\RailLink"))

print("FAILED %d" % fails if fails else "ALL PASS")
sys.exit(1 if fails else 0)
