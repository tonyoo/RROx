# Decode UE5.3 cooked Texture2D (.uexp, inline mip0, DXT1/DXT5) to PNG using Pillow DDS reader.
import os, sys, glob, struct, io, json
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
def dds(w, h, fourcc, data):
    hdr = struct.pack('<4s7I44xII4s5I5I', b'DDS ', 124, 0x1|0x2|0x4|0x1000|0x80000, h, w, len(data), 0, 1,
                      32, 0x4, fourcc, 0, 0, 0, 0, 0, 0x1000, 0, 0, 0, 0)
    return hdr + data
def decode(path):
    b = open(path, 'rb').read(); i = b.find(b'PF_')
    n = struct.unpack_from('<i', b, i-4)[0]; fmt = b[i:i+n-1].decode()
    w, h = struct.unpack_from('<ii', b, i-16)
    p = i + n + 12  # FirstMip?, NumMips, pad -> data
    if fmt == 'PF_DXT1': size, cc = w*h//2, b'DXT1'
    elif fmt == 'PF_DXT5': size, cc = w*h, b'DXT5'
    else: raise SystemExit('unsupported ' + fmt)
    data = b[p:p+size]
    assert len(data) == size
    im = Image.open(io.BytesIO(dds(w, h, cc, data))); im.load()
    return im.convert('RGB'), w, h, fmt
if __name__ == '__main__':
    src, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True); info = {}
    for p in sorted(glob.glob(os.path.join(src, '*', '*.uexp'))):
        name = os.path.splitext(os.path.basename(p))[0]
        im, w, h, fmt = decode(p)
        im.save(os.path.join(out, name + '.png'), optimize=False, compress_level=3)
        info[name] = {'map': os.path.basename(os.path.dirname(p)), 'w': w, 'h': h, 'fmt': fmt}
        print(name, w, h, fmt, flush=True)
    json.dump(info, open(os.path.join(out, 'textures.json'), 'w'), indent=1)
