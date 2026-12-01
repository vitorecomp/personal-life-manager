"""Cut a flat-background generation out to RGBA: flood fill from the borders by colour distance to
the background colour (sampled at the corners), soft alpha ramp at the edge, and despill of the
background tint on the semi-transparent fringe.

Usage: uv run --with pillow --with numpy --with scipy cutout.py IN.png OUT.png [--hard 38 --soft 70]
"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage

args = sys.argv[1:]
src, dst = args[0], args[1]
hard = float(args[args.index("--hard") + 1]) if "--hard" in args else 38.0
soft = float(args[args.index("--soft") + 1]) if "--soft" in args else 70.0

im = np.asarray(Image.open(src).convert("RGB")).astype(np.float32)
h, w, _ = im.shape
k = 24
corners = np.concatenate([im[:k, :k].reshape(-1, 3), im[:k, -k:].reshape(-1, 3),
                          im[-k:, :k].reshape(-1, 3), im[-k:, -k:].reshape(-1, 3)])
bg = np.median(corners, axis=0)
dist = np.sqrt(((im - bg) ** 2).sum(axis=2))

# Background = pixels close to bg that are connected to the border.
near = dist < soft
labels, _ = ndimage.label(near)
border = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
border = border[border != 0]
connected = np.isin(labels, border)

# Background pockets enclosed by hair (between the twin tails and the neck): large regions that are
# almost exactly the background colour. Small or less similar regions (an iris) stay.
min_area = int(args[args.index("--pocket") + 1]) if "--pocket" in args else 1500
ids = np.arange(1, labels.max() + 1)
areas = ndimage.sum(np.ones_like(dist), labels, ids)
medians = ndimage.median(dist, labels, ids)
pockets = ids[(areas >= min_area) & (medians < hard * 0.6) & ~np.isin(ids, border)]
connected |= np.isin(labels, pockets)

alpha = np.ones((h, w), np.float32)
ramp = np.clip((dist - hard) / (soft - hard), 0, 1)
alpha[connected] = ramp[connected]

# Despill: on the fringe, remove the background colour's contribution.
a = alpha[..., None]
fringe = (alpha > 0) & (alpha < 1)
out = im.copy()
safe = np.clip(a, 0.05, 1)
unmixed = (im - (1 - safe) * bg) / safe
out[fringe] = np.clip(unmixed[fringe], 0, 255)

# Edge despill: line-art pixels near the cut were blended with the background colour and are
# opaque, so the fringe pass above misses them. Within a few px of transparency, pull a green
# excess down to the larger of red and blue (lavender, skin, gold and red never have one).
edge = ndimage.binary_dilation(alpha < 0.5, iterations=4) & (alpha > 0)
g_excess = out[..., 1] > np.maximum(out[..., 0], out[..., 2])
fix = edge & g_excess
out[..., 1] = np.where(fix, np.maximum(out[..., 0], out[..., 2]), out[..., 1])

rgba = np.dstack([out, alpha * 255]).round().astype(np.uint8)
Image.fromarray(rgba, "RGBA").save(dst)
print(f"bg={bg.round()} pockets={len(pockets)} despilled={int(fix.sum())} transparent={(alpha == 0).mean():.1%} fringe={fringe.mean():.2%}")
