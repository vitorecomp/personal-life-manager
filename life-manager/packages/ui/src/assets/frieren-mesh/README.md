# Frieren mesh avatar (Cmd+J popup)

The animated Frieren of the web companion popup: a mesh avatar played by
[`mesh-avatar-react`](https://www.npmjs.com/package/mesh-avatar-react) (MIT, WebGL2), authored
with [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio) at commit `fb823c0`
(runtime `mesh-avatar` 0.9.0). She is the one deliberately smooth (not pixelated) picture in the
app; every other sprite stays pixel art.

| File | What it is |
|---|---|
| `frieren.mavatar` | The packed avatar the web app loads (ZIP: `avatar.json`, `rig.json`, built layers and drawn sprites; packed with `--no-source`). |
| `frieren-backdrop.png` | The static ink-splash backdrop behind her (840×720, three colours: `#08080B` and dimmed `#F87C18` / `#F6F6F4`). |
| `source/source.png` | The approved base portrait, 1024×1024 RGBA (front-facing, head and shoulders, transparent background). |
| `source/rig.draft.json`, `source/rig.json` | The rig as drafted (input of `build-layers`) and as built. |
| `source/variants/` | The drawn expression variants (eyes closed, half, smile, sad, surprise; mouths a, i, o), stored as the edited eye/mouth area only, with `offsets.json`. |
| `source/prompts/` | The image-model prompts used for the base, its outfit fix, the variants and the backdrop. |
| `source/tools/` | `nb.py` (one Nano Banana / Gemini image call; reads `NANOBANANA_API` from the root `.env`, never prints it), `cutout.py` (flat background to alpha, edge despill), `shrink_mouth.py` (seats a drawn mouth inside the mouth mask), `restore_variants.py` (rebuilds the full-size variants from the crops). |

## How it was made

1. Base: Gemini (`gemini-2.5-flash-image`) redrew a reference illustration as a front-facing
   head-and-shoulders portrait on a flat background (`prompts/base.txt`); one edit added the red
   collar gem and a plain undershirt (`prompts/base-fix.txt`, pasted back only where it changed);
   `cutout.py --hard 18 --soft 42` removed the background. The reference illustration is someone
   else's artwork and is **not** in this repository.
2. Rig: drafted from 5–20 px grids, checked with the tool's overlays and pose renders. The
   earrings are part of the base (no swinging accessory layer: the builder only lifts red pixels,
   so a swinging earring left its outline behind).
3. Variants: the tool's variant prompts, region described in words, generated from the base and
   imported with `build-sprites` (mask area only). The three mouths were redrawn smaller with
   `shrink_mouth.py --scale 0.68 --top 531 --cx 512.5` to fit her small mouth. The half-open eyes
   crop is stored pre-shifted by −2 px (the importer's shift correction), so a rebuild is identical.
4. Backdrop: one generation (`prompts/backdrop.txt`, 5:4), cropped to 7:6, snapped to the palette
   and dimmed.

## Rebuild

```sh
git clone https://github.com/shinshin86/mesh-avatar-studio ~/tools/mesh-avatar-studio
cd ~/tools/mesh-avatar-studio && git checkout fb823c0 && npm install && npx playwright install chromium
uv run tools/new-project.py <this folder>/source/source.png frieren
cp <this folder>/source/rig.draft.json projects/frieren/rig.draft.json
uv run --with numpy --with pillow --with opencv-python-headless tools/build-layers.py projects/frieren --rig rig.draft.json
uv run --with numpy --with pillow --with opencv-python-headless tools/variant-requests.py projects/frieren
uv run --with pillow <this folder>/source/tools/restore_variants.py projects/frieren
uv run --with numpy --with pillow --with opencv-python-headless tools/build-sprites.py projects/frieren
npm run render-poses -- projects/frieren          # review images in projects/frieren/review/
npm run pack-avatar -- projects/frieren --no-source -o <this folder>/frieren.mavatar
npm run validate-avatar -- <this folder>/frieren.mavatar
```

Open `npm run dev` → **Open project** → `projects/frieren` to adjust handles in the editor; after
editing eye outlines, rebuild the layers and sprites before packing.
