"""Rebuild the full-size drawn variants that mesh-avatar-studio's build-sprites expects.

Each variants/<name>.png in this folder is only the edited eye or mouth area (the importer keeps
nothing else); this pastes it back onto source.png at its offset and writes
<project>/variants/<name>.png.

Usage: uv run --with pillow tools/restore_variants.py <mesh-avatar-studio>/projects/frieren
"""
import json, pathlib, sys
from PIL import Image

here = pathlib.Path(__file__).resolve().parent.parent
project = pathlib.Path(sys.argv[1])
meta = json.loads((here / "variants" / "offsets.json").read_text())
source = Image.open(here / "source.png").convert("RGBA")
(project / "variants").mkdir(parents=True, exist_ok=True)
for name, (x, y) in meta["offsets"].items():
    full = source.copy()
    full.paste(Image.open(here / "variants" / f"{name}.png").convert("RGBA"), (x, y))
    full.save(project / "variants" / f"{name}.png")
    print("wrote", name)
