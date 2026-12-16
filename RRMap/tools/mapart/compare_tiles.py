# XZX-52: compare two art\\game folders (e.g. the old Python/webp tiles and the new mapart.js/jpg tiles).
# Checks per map: same kinds, the same tile grid (levels, sizes, tiles per side), the same half and cm_per_px,
# then every tile pair: same size, mean absolute pixel difference (0-255) under --max-mean (default 8).
# Usage: python compare_tiles.py [--max-mean=8] <ref art\\game> <new art\\game> [Map ...]     needs Pillow (webp + jpeg)
import os, sys, json
from PIL import Image, ImageChops, ImageStat

def load(d):
    with open(os.path.join(d, "maps.json"), encoding="utf-8") as f:
        return json.load(f)

def tile(d, doc, m, kind, L, tx, ty):
    ext = doc.get("ext", "webp")
    return Image.open(os.path.join(d, m, kind, str(L), "%d_%d.%s" % (tx, ty, ext))).convert("RGB")

def main(a):
    max_mean = 8.0
    if a and a[0].startswith("--max-mean="):
        max_mean = float(a[0].split("=", 1)[1]); a = a[1:]
    ref_d, new_d, only = a[0], a[1], a[2:]
    ref, new = load(ref_d), load(new_d)
    bad = 0
    for m in (only or sorted(ref["maps"])):
        r, n = ref["maps"].get(m), new["maps"].get(m)
        if not n:
            print(m, "MISSING in new"); bad += 1; continue
        same_half = abs(r["half"] - n["half"]) < 1e-6
        grid_r = [(l["level"], l["size"], l["tiles"]) for l in r["levels"]]
        grid_n = [(l["level"], l["size"], l["tiles"]) for l in n["levels"]]
        cm_ok = all(abs(x["cm_per_px"] - y["cm_per_px"]) < 1e-9 for x, y in zip(r["levels"], n["levels"]))
        print("%s half %s/%s %s, grid %s, cm_per_px %s, kinds %s" % (m, r["half"], n["half"], "ok" if same_half else "DIFF",
              "ok" if grid_r == grid_n else "DIFF %s vs %s" % (grid_r, grid_n), "ok" if cm_ok else "DIFF", sorted(n["kinds"])))
        if not (same_half and grid_r == grid_n and cm_ok and sorted(r["kinds"]) == sorted(n["kinds"])): bad += 1
        for kind in sorted(r["kinds"]):
            if kind not in n["kinds"]: continue
            for lv in r["levels"]:
                L, k = lv["level"], lv["tiles"]
                means, worst, count = [], (0, None), 0
                for ty in range(k):
                    for tx in range(k):
                        a_, b_ = tile(ref_d, ref, m, kind, L, tx, ty), tile(new_d, new, m, kind, L, tx, ty)
                        if a_.size != b_.size:
                            print("  %s L%d %d_%d size %s vs %s" % (kind, L, tx, ty, a_.size, b_.size)); bad += 1; continue
                        mean = sum(ImageStat.Stat(ImageChops.difference(a_, b_)).mean) / 3
                        means.append(mean); count += 1
                        if mean > worst[0]: worst = (mean, "%d_%d" % (tx, ty))
                avg = sum(means) / max(1, len(means))
                flag = "ok" if worst[0] <= max_mean else "TOO DIFFERENT"
                if worst[0] > max_mean: bad += 1
                print("  %-6s L%d %3d tiles  mean diff %.2f  worst %.2f (%s)  %s" % (kind, L, count, avg, worst[0], worst[1], flag))
    print("RESULT", "PASS" if not bad else "FAIL (%d)" % bad)
    return 1 if bad else 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
