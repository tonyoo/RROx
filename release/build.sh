#!/usr/bin/env bash
# Builds the RailLink release on Linux (tested on Debian with node 24, makensis 3.11, osslsigncode, zip):
#   release/build/out/RailLink-Setup-v<ver>.exe        NSIS installer (map program + RRWorld + UE4SS)
#   release/build/out/RailLink-v<ver>-portable.zip     RailLink.exe + map files + RRWorld mod, no installer
#   release/build/out/SHA256SUMS
# Usage: release/build.sh <version, e.g. 0.1.0>
# Env:   ART_SRC  folder holding the old RROx bg6/ and bg11/ tile folders (default: git archive of the
#                 Archived-version branch, plugins/map/src/renderer/images)
#        CACHE    download cache (default release/build/cache)
# Nothing here is committed: release/build/ is in .gitignore. RRMap/art/game (tiles made from the game's
# own map images) is never packed: RailLink.exe builds art\game itself on the user's PC from the user's own game
# files (release/mapart.js, bundled with its vendored JPEG encoder; XZX-52).
set -euo pipefail
VERSION="${1:?usage: release/build.sh <version>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
B="$HERE/build"
CACHE="${CACHE:-$B/cache}"
STAGE="$B/stage"
OUT="$B/out"
UE4SS_URL="https://github.com/UE4SS-RE/RE-UE4SS/releases/download/v4.0.0/UE4SS_v4.0.0.zip"
UE4SS_SHA256="251ad0d1381a241750e036f5918cbf2b5d7ec58ebc608cb2dd09d459d0c81e45"
NODE_VER="$(node -v)"   # the SEA blob must come from the same Node version as the node.exe it goes into

mkdir -p "$CACHE"
rm -rf "$STAGE" "$OUT" && mkdir -p "$STAGE/app" "$STAGE/mod/RRWorld/Scripts" "$STAGE/ue4ss" "$OUT"
cd "$HERE"
[ -d node_modules/esbuild ] || npm ci --no-audit --no-fund || npm install --no-audit --no-fund

echo "== bundle (esbuild) and SEA blob ($NODE_VER)"
npx esbuild launcher.js --bundle --platform=node --target=node24 --format=cjs --log-level=warning \
    --outfile="$B/raillink-bundle.js"
sed -i "s/__RAILLINK_VERSION__/$VERSION/" "$B/raillink-bundle.js"
node --experimental-sea-config sea-config.json

echo "== node.exe $NODE_VER (win-x64) + inject"
NZ="node-$NODE_VER-win-x64.zip"
[ -f "$CACHE/$NZ" ] || curl -sfL -o "$CACHE/$NZ" "https://nodejs.org/dist/$NODE_VER/$NZ"
curl -sfL -o "$CACHE/SHASUMS256-$NODE_VER.txt" "https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt"
(cd "$CACHE" && grep " $NZ\$" "SHASUMS256-$NODE_VER.txt" | sha256sum -c -)
rm -rf "$B/node" && mkdir -p "$B/node"
unzip -q -o "$CACHE/$NZ" "node-$NODE_VER-win-x64/node.exe" "node-$NODE_VER-win-x64/LICENSE" -d "$B/node"
rm -f "$B/RailLink.exe"
osslsigncode remove-signature -in "$B/node/node-$NODE_VER-win-x64/node.exe" -out "$B/RailLink.exe" >/dev/null
npx postject "$B/RailLink.exe" NODE_SEA_BLOB "$B/sea-prep.blob" \
    --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 >/dev/null
cp "$B/RailLink.exe" "$STAGE/app/RailLink.exe"

echo "== map files"
cp -r "$ROOT/RRMap/public" "$STAGE/app/public"
cp -r "$ROOT/RRMap/control" "$STAGE/app/control"   # XZX-54 control window page (served on 127.0.0.1 only)
mkdir -p "$STAGE/app/art"
if [ -n "${ART_SRC:-}" ]; then
    cp -r "$ART_SRC/bg6" "$ART_SRC/bg11" "$STAGE/app/art/"
else
    git -C "$ROOT" archive Archived-version plugins/map/src/renderer/images/bg6 plugins/map/src/renderer/images/bg11 \
        | tar -x -C "$STAGE/app/art" --strip-components=5
fi
[ -d "$STAGE/app/art/bg6/10" ] && [ -d "$STAGE/app/art/bg11/10" ] || { echo "bg6/bg11 tiles missing"; exit 1; }
[ ! -e "$STAGE/app/art/game" ] || { echo "art/game must not be packed (built on the user's PC)"; exit 1; }
grep -q "decodeTexture" "$B/raillink-bundle.js" || { echo "mapart.js missing from the bundle"; exit 1; }
grep -q "createControl" "$B/raillink-bundle.js" || { echo "control.js missing from the bundle"; exit 1; }
[ -f "$STAGE/app/control/control.html" ] || { echo "control page missing"; exit 1; }
mkdir -p "$STAGE/app/docs" "$STAGE/app/LICENSES"
cp "$ROOT/README.md" "$ROOT/INSTALL.md" "$STAGE/app/docs/"
cp "$HERE/LICENSES/"* "$STAGE/app/LICENSES/"
cp "$B/node/node-$NODE_VER-win-x64/LICENSE" "$STAGE/app/LICENSES/Node.js-LICENSE.txt"

echo "== RRWorld (repo defaults: allow_rescue_car = false)"
cp "$ROOT/RRWorld/Scripts/"{main,util,ipc,export,commands,config,autopilot,mu,dispatch,autofire,curve}.lua "$STAGE/mod/RRWorld/Scripts/"
grep -q "allow_rescue_car = false" "$STAGE/mod/RRWorld/Scripts/config.lua"

echo "== UE4SS v4.0.0 (pinned)"
[ -f "$CACHE/UE4SS_v4.0.0.zip" ] || curl -sfL -o "$CACHE/UE4SS_v4.0.0.zip" "$UE4SS_URL"
echo "$UE4SS_SHA256  $CACHE/UE4SS_v4.0.0.zip" | sha256sum -c -
unzip -q "$CACHE/UE4SS_v4.0.0.zip" -d "$STAGE/ue4ss"
cp "$STAGE/ue4ss/ue4ss/LICENSE" "$STAGE/app/LICENSES/UE4SS-LICENSE.txt"
# Uninstall list: exactly the files from the UE4SS zip (mods.txt is kept), then empty folders bottom-up.
python3 - "$STAGE/ue4ss" "$B/ue4ss_uninstall.nsh" <<'PY'
import os, sys
root, out = sys.argv[1], sys.argv[2]
files, dirs = [], set()
for d, ds, fs in os.walk(root):
    rel = os.path.relpath(d, root)
    if rel != ".": dirs.add(rel)
    for f in fs:
        r = os.path.normpath(os.path.join(rel, f))
        if r.replace(os.sep, "/") == "ue4ss/Mods/mods.txt": continue
        files.append(r)
with open(out, "w", newline="\r\n") as h:
    for r in sorted(files): h.write('Delete "$Win64\\%s"\n' % r.replace("/", "\\"))
    h.write('Delete "$Win64\\ue4ss\\UE4SS.log"\nDelete "$Win64\\ue4ss\\imgui.ini"\n')
    for r in sorted(dirs, key=lambda x: -x.count(os.sep)): h.write('RMDir "$Win64\\%s"\n' % r.replace("/", "\\"))
PY

echo "== installer (makensis)"
(cd "$HERE/installer" && makensis -V2 -X"!addincludedir $B" -DVERSION="$VERSION" -DSTAGE="$STAGE" \
    -DOUTFILE="$OUT/RailLink-Setup-v$VERSION.exe" RailLink.nsi)

echo "== portable zip"
P="$B/portable" && rm -rf "$P" && mkdir -p "$P/RailLink" "$P/RRWorld"
cp -r "$STAGE/app/"* "$P/RailLink/"
printf 'Portable mode: map names and logs are kept in this folder (data\\, logs\\).\r\n' > "$P/RailLink/portable.txt"
cp -r "$STAGE/mod/RRWorld/Scripts" "$P/RRWorld/"
cp "$HERE/PORTABLE.txt" "$P/README-portable.txt"
(cd "$P" && zip -q -r -9 "$OUT/RailLink-v$VERSION-portable.zip" RailLink RRWorld README-portable.txt)

(cd "$OUT" && sha256sum RailLink-Setup-v$VERSION.exe RailLink-v$VERSION-portable.zip > SHA256SUMS)
ls -l "$OUT" && cat "$OUT/SHA256SUMS"
