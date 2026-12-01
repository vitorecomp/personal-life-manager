"""Shrink a drawn mouth variant and re-seat it inside the mouth mask.

The drawing = pixels that differ from source.png near the mouth. It is scaled by --scale around its
own centre and moved so its top sits at --top (y, px), centred on the closed mouth (--cx), then
composited back onto source.png with a soft alpha from the colour difference.

Usage: uv run --with pillow --with numpy --with scipy shrink_mouth.py SOURCE VARIANT OUT --scale 0.7 --top 531 --cx 512.5
"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage

src_p, var_p, out_p = sys.argv[1:4]
opt = lambda k, d: float(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
scale, top, cx = opt("--scale", 0.7), opt("--top", 531), opt("--cx", 512.5)

src = Image.open(src_p).convert("RGBA")
var = Image.open(var_p).convert("RGBA")
S = np.asarray(src).astype(np.float32)
V = np.asarray(var).astype(np.float32)

# Region around the mouth only (never the chin outline or the nose).
y0, y1, x0, x1 = 505, 590, 455, 570
diff = np.abs(V[..., :3] - S[..., :3]).sum(axis=2)
region = np.zeros(diff.shape, bool); region[y0:y1, x0:x1] = True
core = (diff > 60) & region
core = ndimage.binary_opening(core, iterations=1)
lab, n = ndimage.label(core)
if n == 0:
    sys.exit("no mouth drawing found")
sizes = ndimage.sum(core, lab, range(1, n + 1))
core = lab == (1 + int(np.argmax(sizes)))          # the mouth blob
core = ndimage.binary_fill_holes(ndimage.binary_closing(core, iterations=2))
ys, xs = np.where(core)
by0, by1, bx0, bx1 = ys.min() - 3, ys.max() + 4, xs.min() - 3, xs.max() + 4

# Soft alpha: full inside the blob, fading over 2 px outside it.
dist_out = ndimage.distance_transform_edt(~core)
alpha = np.clip(1 - dist_out / 2.5, 0, 1)

patch = np.dstack([V[by0:by1, bx0:bx1, :3], alpha[by0:by1, bx0:bx1] * 255]).astype(np.uint8)
pim = Image.fromarray(patch, "RGBA")
w, h = pim.size
nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
pim = pim.resize((nw, nh), Image.LANCZOS)

out = src.copy()
px, py = round(cx - nw / 2), round(top - 3 * scale)
# Remove the closed mouth line under the new mouth (it would show through the soft edge).
base = np.asarray(out).astype(np.float32)
skin = np.median(S[y0 + 10:y0 + 22, 470:500, :3].reshape(-1, 3), axis=0)
line = np.zeros(diff.shape, bool); line[534:545, 484:542] = True
dark = (S[..., :3].sum(axis=2) < 600) & line
base[dark, :3] = skin
out = Image.fromarray(base.round().astype(np.uint8), "RGBA")
out.alpha_composite(pim, (px, py))
out.save(out_p)
print(f"blob {bx1 - bx0}x{by1 - by0} -> {nw}x{nh} at ({px},{py})")
