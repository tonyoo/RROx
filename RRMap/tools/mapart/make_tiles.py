# Build RRMap ground tiles from the decoded 6144x6144 game textures.
# The game texture has +X to the right and +Y down. The RailLink screen has +X left and +Y up,
# so every image is rotated 180 degrees here; tile (tx, ty) at level L then covers
#   X from HALF - tx*T*s_L down to HALF - (tx+1)*T*s_L, and Y likewise (s_L = 2*HALF/size_L cm per px).
import os, sys, json
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
SRC, OUT = sys.argv[1], sys.argv[2]
T = 512
MAPS = {  # OrthographicWidth from DA_MM_<Map> (cm)
    "AuroraFalls": {"width": 612100, "maxi": "MaxiMap_Image_AuroraFalls_AdjustedColors", "mini": "MiniMap_Image_AuroraFalls", "height": "HeightMap_Image_AuroraFalls"},
    "MesaPlains":  {"width": 612100, "maxi": "Maximap_Image_MesaPlains", "mini": "Minimap_Image_MesaPlains", "height": "HeightMap_Image_MesaPlains"},
    "PineValley":  {"width": 408100, "maxi": "MaxiMap_Image_PineValley", "mini": "MiniMap_Image_PineValley", "height": "HeightMap_Image_PineValley"},
    "LakeValley":  {"width": 408100, "maxi": "MaxiMap_Image_LakeValley_AdjustedColors", "mini": "MiniMap_Image_LakeValley", "height": "HeightMap_Image_LakeValley"},
}
SIZES = [6144, 3072, 1536, 768]
only = sys.argv[3:]
manifest = {"tile": T, "rotated": 180, "note": "tile (tx,ty) level L covers X in [half-(tx+1)*tile*cm, half-tx*tile*cm], same for Y", "maps": {}}
for name, m in MAPS.items():
    half = m["width"] / 2
    entry = {"half": half, "source_px": 6144, "levels": [], "kinds": {}}
    for L, size in enumerate(SIZES):
        n = (size + T - 1) // T
        entry["levels"].append({"level": L, "size": size, "cm_per_px": 2 * half / size, "tiles": n})
    for kind in ("maxi", "mini", "height"):
        entry["kinds"][kind] = m[kind]
        if only and kind not in only: continue
        im = Image.open(os.path.join(SRC, m[kind] + ".png")).convert("RGB").transpose(Image.ROTATE_180)
        for L, size in enumerate(SIZES):
            lim = im if size == im.size[0] else im.resize((size, size), Image.LANCZOS)
            d = os.path.join(OUT, name, kind, str(L)); os.makedirs(d, exist_ok=True)
            n = (size + T - 1) // T
            for ty in range(n):
                for tx in range(n):
                    tile = lim.crop((tx * T, ty * T, min(size, (tx + 1) * T), min(size, (ty + 1) * T)))
                    tile.save(os.path.join(d, "%d_%d.webp" % (tx, ty)), "WEBP", quality=82, method=4)
        print(name, kind, "done", flush=True)
    manifest["maps"][name] = entry
with open(os.path.join(OUT, "maps.json"), "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=1)
