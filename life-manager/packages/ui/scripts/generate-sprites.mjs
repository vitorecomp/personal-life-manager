import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { writeGuildArt } from './guild-art.mjs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii, dataBuf) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

export function encodeRgbaPng(width, height, rgba) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`Invalid RGBA buffer length: expected ${width * height * 4}, got ${rgba.length}`);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth = 8
  ihdr[9] = 6; // color type = 6 (RGBA)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const rawScanlines = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowOffset = y * (1 + stride);
    rawScanlines[rowOffset] = 0x00;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(rawScanlines, rowOffset + 1);
  }

  const idatData = deflateSync(rawScanlines, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idatData),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hexToRgba(hex, alpha = 255) {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return [r, g, b, alpha];
}

function createSurface(width, height) {
  const data = new Uint8Array(width * height * 4);
  const setPx = (x, y, color) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
    const idx = (iy * width + ix) * 4;
    data[idx] = color[0];
    data[idx + 1] = color[1];
    data[idx + 2] = color[2];
    data[idx + 3] = color[3] ?? 255;
  };
  const fillRect = (x, y, w, h, color) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        setPx(x + dx, y + dy, color);
      }
    }
  };
  const strokeRect = (x, y, w, h, color) => {
    for (let dx = 0; dx < w; dx++) {
      setPx(x + dx, y, color);
      setPx(x + dx, y + h - 1, color);
    }
    for (let dy = 0; dy < h; dy++) {
      setPx(x, y + dy, color);
      setPx(x + w - 1, y + dy, color);
    }
  };
  const fillEllipse = (cx, cy, rx, ry, color) => {
    for (let dy = -ry; dy <= ry; dy++) {
      for (let dx = -rx; dx <= rx; dx++) {
        if ((dx * dx) / (rx * rx || 1) + (dy * dy) / (ry * ry || 1) <= 1.0) {
          setPx(cx + dx, cy + dy, color);
        }
      }
    }
  };
  return { width, height, data, setPx, fillRect, strokeRect, fillEllipse };
}

// ============================================================================
// 1. FRIEREN MINI (256x224, 32x32 frames, 8 cols x 7 rows)
// ============================================================================
function buildFrierenMini() {
  const W = 256;
  const H = 224;
  const s = createSurface(W, H);

  const C_OUTLINE = hexToRgba('#0B0D14');
  const C_HAIR_HI = hexToRgba('#EEF3FF');
  const C_HAIR_MID = hexToRgba('#C7D4EE');
  const C_HAIR_SH = hexToRgba('#8A9CC4');
  const C_SKIN = hexToRgba('#FFE7D6');
  const C_SKIN_SH = hexToRgba('#E6BEA8');
  const C_EYE = hexToRgba('#2CE5F2');
  const C_CAPE = hexToRgba('#F6F6F4');
  const C_CAPE_SH = hexToRgba('#D2D6E0');
  const C_GOLD = hexToRgba('#F59E0B');
  const C_RED = hexToRgba('#EB4511');
  const C_BOOT = hexToRgba('#1F2433');
  const C_STAFF = hexToRgba('#7C3F23');
  const C_BOOK = hexToRgba('#6B2D5C');
  const C_PAGE = hexToRgba('#FAF3DD');
  const C_FLORA = hexToRgba('#38BDF8');
  const C_MIMIC_WOOD = hexToRgba('#8B5A2B');
  const C_MIMIC_GOLD = hexToRgba('#D4AF37');

  function drawMiniBase(ox, oy, opts = {}) {
    const {
      bobY = 0,
      tailSway = 0,
      blink = false,
      bootAlt = 0,
      stride = 0,
      holdingBook = false,
      pageTurn = 0,
      casting = 0,
      sipping = 0,
      napping = 0,
      mimicStep = -1,
    } = opts;

    if (mimicStep >= 0) {
      // Row 6: Mimic gag! Chest on right (x=13..29, y=16..31), Frieren legs kicking on left (x=2..14)
      const chomp = mimicStep % 2;
      s.fillRect(ox + 13, oy + 17 + chomp, 16, 14 - chomp, C_MIMIC_WOOD);
      s.strokeRect(ox + 13, oy + 17 + chomp, 16, 14 - chomp, C_OUTLINE);
      s.fillRect(ox + 14, oy + 22, 14, 2, C_MIMIC_GOLD);
      // Mimic teeth
      for (let tx = 14; tx < 26; tx += 3) {
        s.setPx(ox + tx, oy + 21 + chomp, C_CAPE);
        s.setPx(ox + tx + 1, oy + 24, C_CAPE);
      }
      // Frieren skirt + twin-tails sticking out
      s.fillRect(ox + 9, oy + 21, 6, 6, C_CAPE);
      s.strokeRect(ox + 9, oy + 21, 6, 6, C_OUTLINE);
      s.fillRect(ox + 10, oy + 15 + chomp, 5, 4, C_HAIR_MID);
      // Kicking boots alternating
      const legA = mimicStep % 2 === 0 ? -2 : 2;
      const legB = -legA;
      s.fillRect(ox + 3, oy + 23 + legA, 6, 3, C_BOOT);
      s.fillRect(ox + 4, oy + 27 + legB, 6, 3, C_BOOT);
      // Distress '!' mark on odd frames
      if (mimicStep % 2 === 1) {
        s.fillRect(ox + 7, oy + 7, 2, 4, C_RED);
        s.fillRect(ox + 7, oy + 12, 2, 2, C_RED);
      }
      return;
    }

    if (napping > 0) {
      // Row 5: Cozy nap curled on ledge (y=18..31)
      const breath = napping === 2 || napping === 3 ? 1 : 0;
      s.fillRect(ox + 6, oy + 21 - breath, 18, 9 + breath, C_CAPE);
      s.strokeRect(ox + 6, oy + 21 - breath, 18, 9 + breath, C_OUTLINE);
      s.fillRect(ox + 8, oy + 17, 9, 7, C_SKIN);
      s.fillRect(ox + 7, oy + 15, 11, 4, C_HAIR_HI);
      s.fillRect(ox + 5, oy + 17, 4, 9, C_HAIR_MID);
      // Closed eye line
      s.fillRect(ox + 11, oy + 20, 3, 1, C_OUTLINE);
      // Boots tucked at right
      s.fillRect(ox + 22, oy + 27, 5, 4, C_BOOT);
      // Floating Zzz ascending
      const zy = oy + 13 - napping * 2;
      const zx = ox + 21 + napping;
      s.fillRect(zx, zy, 3, 1, C_HAIR_MID);
      s.setPx(zx + 1, zy + 1, C_HAIR_MID);
      s.fillRect(zx, zy + 2, 3, 1, C_HAIR_MID);
      return;
    }

    const hy = oy + 7 + bobY;
    // Twin-tails left & right
    s.fillRect(ox + 6 + tailSway, hy + 4, 4, 13, C_HAIR_MID);
    s.fillRect(ox + 7 + tailSway, hy + 4, 2, 11, C_HAIR_HI);
    s.strokeRect(ox + 6 + tailSway, hy + 4, 4, 13, C_OUTLINE);

    s.fillRect(ox + 21 + tailSway, hy + 4, 4, 13, C_HAIR_MID);
    s.fillRect(ox + 22 + tailSway, hy + 4, 2, 11, C_HAIR_HI);
    s.strokeRect(ox + 21 + tailSway, hy + 4, 4, 13, C_OUTLINE);

    // Ahoge on top
    s.fillRect(ox + 15 + tailSway, hy - 3, 3, 2, C_HAIR_HI);
    s.setPx(ox + 17 + tailSway, hy - 4, C_OUTLINE);

    // Head + Pointed Elf Ears
    s.fillRect(ox + 8, hy + 5, 2, 2, C_SKIN); // Left elf ear
    s.fillRect(ox + 21, hy + 5, 2, 2, C_SKIN); // Right elf ear
    s.fillRect(ox + 10, hy, 11, 10, C_SKIN);
    s.fillRect(ox + 10, hy + 8, 11, 2, C_SKIN_SH);
    // Hair crown & bangs
    s.fillRect(ox + 10, hy, 11, 4, C_HAIR_HI);
    s.fillRect(ox + 10, hy + 3, 3, 3, C_HAIR_MID);
    s.fillRect(ox + 18, hy + 3, 3, 3, C_HAIR_MID);
    s.strokeRect(ox + 9, hy - 1, 13, 11, C_OUTLINE);

    // Eyes
    if (blink || sipping >= 2) {
      s.fillRect(ox + 12, hy + 6, 2, 1, C_OUTLINE);
      s.fillRect(ox + 17, hy + 6, 2, 1, C_OUTLINE);
    } else {
      s.fillRect(ox + 12, hy + 5, 2, 2, C_EYE);
      s.fillRect(ox + 17, hy + 5, 2, 2, C_EYE);
      s.fillRect(ox + 12, hy + 4, 2, 1, C_OUTLINE);
      s.fillRect(ox + 17, hy + 4, 2, 1, C_OUTLINE);
    }

    // Torso / Mage Capelet
    const ty = hy + 10;
    s.fillRect(ox + 10, ty, 11, 9, C_CAPE);
    s.fillRect(ox + 10, ty + 6, 11, 3, C_CAPE_SH);
    s.fillRect(ox + 11, ty + 1, 9, 1, C_GOLD);
    s.fillRect(ox + 15, ty + 2, 2, 2, C_RED);
    s.strokeRect(ox + 9, ty, 13, 9, C_OUTLINE);

    // Boots flush with y=31 ledge
    const b1y = oy + 27 + (bootAlt > 0 ? -1 : 0);
    const b2y = oy + 27 + (bootAlt < 0 ? -1 : 0);
    s.fillRect(ox + 11 + stride, b1y, 4, 32 - (b1y - oy), C_BOOT);
    s.fillRect(ox + 16 - stride, b2y, 4, 32 - (b2y - oy), C_BOOT);

    if (stride !== 0) {
      // Diagonal staff in walk_ledge
      for (let k = 0; k < 14; k++) {
        s.setPx(ox + 7 + k, oy + 26 - k, C_STAFF);
      }
      s.fillRect(ox + 20, oy + 11, 3, 3, C_RED);
    }

    if (holdingBook) {
      s.fillRect(ox + 11, ty + 3, 9, 5, C_BOOK);
      s.fillRect(ox + 12, ty + 3, 7, 3, C_PAGE);
      if (pageTurn > 0) {
        s.fillRect(ox + 14 + pageTurn, ty + 1, 3, 2, C_PAGE);
        s.setPx(ox + 15 + pageTurn, ty - 1, C_EYE);
      }
    }

    if (casting > 0) {
      // Staff on right + sprouting blue flora
      s.fillRect(ox + 24, oy + 9, 2, 21, C_STAFF);
      s.fillRect(ox + 23, oy + 7, 4, 3, C_RED);
      const radius = Math.min(6, casting);
      s.strokeRect(ox + 24 - Math.floor(radius / 2), oy + 8 - Math.floor(radius / 2), radius + 2, radius + 2, C_EYE);
      const flowerCount = Math.min(3, Math.floor((casting + 1) / 2));
      for (let f = 0; f < flowerCount; f++) {
        const fx = ox + 3 + f * 7;
        const fy = oy + 28 - (casting % 2);
        s.fillRect(fx, fy, 3, 3, C_FLORA);
        s.setPx(fx + 1, fy + 1, C_CAPE);
      }
    }

    if (sipping > 0) {
      const cupLift = sipping >= 2 && sipping <= 4 ? -2 : 0;
      s.fillRect(ox + 14, ty + 2 + cupLift, 4, 3, C_CAPE);
      s.strokeRect(ox + 14, ty + 2 + cupLift, 4, 3, C_OUTLINE);
      // Rising steam pixels
      s.setPx(ox + 15 + (sipping % 2), ty - 1 - (sipping % 3), C_CAPE_SH);
      s.setPx(ox + 16, ty - 3 - (sipping % 2), C_CAPE);
    }
  }

  // Row 0: idle_ledge_sit (6 frames)
  for (let f = 0; f < 6; f++) {
    drawMiniBase(f * 32, 0 * 32, {
      bobY: f === 2 || f === 3 ? 1 : 0,
      tailSway: f === 2 || f === 3 ? 1 : f === 5 ? -1 : 0,
      blink: f === 4,
      bootAlt: f % 2 === 0 ? 1 : -1,
    });
  }
  // Row 1: walk_ledge (6 frames)
  for (let f = 0; f < 6; f++) {
    const strides = [-2, -1, 0, 2, 1, 0];
    drawMiniBase(f * 32, 1 * 32, {
      bobY: f % 3 === 1 ? -1 : 0,
      tailSway: f % 2 === 0 ? -1 : 1,
      stride: strides[f],
      bootAlt: f % 2 === 0 ? 1 : -1,
    });
  }
  // Row 2: read_grimoire (6 frames)
  for (let f = 0; f < 6; f++) {
    drawMiniBase(f * 32, 2 * 32, {
      bobY: f >= 2 && f <= 4 ? 1 : 0,
      holdingBook: true,
      pageTurn: f === 2 ? 1 : f === 3 ? 2 : f === 4 ? 3 : 0,
      blink: f === 3,
    });
  }
  // Row 3: cast_blue_flora (8 frames)
  for (let f = 0; f < 8; f++) {
    drawMiniBase(f * 32, 3 * 32, {
      bobY: f >= 2 && f <= 5 ? -1 : 0,
      tailSway: f >= 3 ? 1 : 0,
      casting: f + 1,
    });
  }
  // Row 4: sip_tea (6 frames)
  for (let f = 0; f < 6; f++) {
    drawMiniBase(f * 32, 4 * 32, {
      sipping: f + 1,
      tailSway: f === 3 ? 1 : 0,
    });
  }
  // Row 5: cozy_nap (4 frames)
  for (let f = 0; f < 4; f++) {
    drawMiniBase(f * 32, 5 * 32, {
      napping: f + 1,
    });
  }
  // Row 6: mimic_gag (8 frames)
  for (let f = 0; f < 8; f++) {
    drawMiniBase(f * 32, 6 * 32, {
      mimicStep: f,
    });
  }

  const descriptor = {
    meta: {
      app: 'hermes-os-sprite-v1',
      version: '1.0.0',
      image: 'frieren-mini.png',
      format: 'RGBA8888',
      size: { w: W, h: H },
      frameSize: { w: 32, h: 32 },
      scale: 2,
    },
    animations: {
      idle_ledge_sit: { row: 0, frames: 6, fps: 8, loop: true },
      walk_ledge: { row: 1, frames: 6, fps: 10, loop: true },
      read_grimoire: { row: 2, frames: 6, fps: 8, loop: true },
      cast_blue_flora: { row: 3, frames: 8, fps: 10, loop: false },
      sip_tea: { row: 4, frames: 6, fps: 8, loop: true },
      cozy_nap: { row: 5, frames: 4, fps: 6, loop: true },
      mimic_gag: { row: 6, frames: 8, fps: 10, loop: false },
    },
  };

  return { png: encodeRgbaPng(W, H, s.data), descriptor };
}

// ============================================================================
// 2. FRIEREN PORTRAIT (1536x160, 128x160 frames, 12 cols x 1 row — REF-14/14b)
// ============================================================================
function buildFrierenPortrait() {
  const FW = 128;
  const FH = 160;
  const FRAMES = 12;
  const W = FW * FRAMES;
  const H = FH;
  const s = createSurface(W, H);

  const SKY_0 = hexToRgba('#050814');
  const SKY_1 = hexToRgba('#091126');
  const SKY_2 = hexToRgba('#0E1A38');
  const SKY_3 = hexToRgba('#132347');
  const STAR_BRIGHT = hexToRgba('#DCE8FF');
  const STAR_MID = hexToRgba('#7FA6E8');
  const STAR_DIM = hexToRgba('#4A69A8');
  const GLINT_WHITE = hexToRgba('#F6F6F4');
  const GLINT_CYAN = hexToRgba('#2CE5F2');

  const OUT_DARK = hexToRgba('#070A14');
  const HAIR_HI = hexToRgba('#B8CFF8');
  const HAIR_MID = hexToRgba('#6D90D6');
  const HAIR_SH = hexToRgba('#314E96');
  const SKIN_LIT = hexToRgba('#8D99C4');
  const SKIN_SH = hexToRgba('#5A6694');
  const EYE_CYAN = hexToRgba('#2CE5F2');
  const EYE_ICE = hexToRgba('#67E8F9');
  const TUNIC_BG = hexToRgba('#090C18');
  const TUNIC_FOLD = hexToRgba('#161E38');
  const CREST_BLUE = hexToRgba('#5B7EC9');
  const CREST_HI = hexToRgba('#8CA4D6');
  const GRASS_DARK = hexToRgba('#04060E');

  // 4-phase motion tables across 12 frames (REF-14b keyframes 1..4)
  // Phase 1 (0..2): Calm half-lidded gaze
  // Phase 2 (3..5): Wind lifting twin-tails & ahoge bend
  // Phase 3 (6..8): Slow closed-eye blink + ~4deg head tilt
  // Phase 4 (9..11): Peak ~7deg head tilt & wind billow -> smooth return
  const WIND_OFFSETS = [0, 0, 1, 2, 4, 6, 7, 8, 9, 11, 10, 4];
  const AHOGE_DX = [0, 0, 0, 1, 2, 3, 3, 4, 4, 5, 4, 2];
  const HEAD_DX = [0, 0, 0, 0, 1, 1, 2, 2, 2, 3, 4, 1];
  const HEAD_DY = [0, 0, 0, 0, 0, 0, 1, 1, 1, 2, 2, 1];
  const EYE_STATE = [0, 0, 0, 0, 0, 1, 2, 2, 2, 2, 2, 1]; // 0=half-lidded, 1=75% closing, 2=closed blink
  const GRASS_SWAY = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 1];
  const GLINT_ARMS = [3, 3, 4, 4, 3, 2, 3, 4, 5, 4, 3, 3];

  function drawCrossGlint(cx, cy, armLen, color) {
    s.setPx(cx, cy, GLINT_WHITE);
    for (let d = 1; d <= armLen; d++) {
      const c = d === armLen ? STAR_MID : color;
      s.setPx(cx - d, cy, c);
      s.setPx(cx + d, cy, c);
      s.setPx(cx, cy - d, c);
      s.setPx(cx, cy + d, c);
    }
  }

  for (let f = 0; f < FRAMES; f++) {
    const ox = f * FW;
    const wind = WIND_OFFSETS[f];
    const ahogeDx = AHOGE_DX[f];
    const headDx = HEAD_DX[f];
    const headDy = HEAD_DY[f];
    const eyeMode = EYE_STATE[f];
    const grassDx = GRASS_SWAY[f];

    // 1. Nocturnal sky gradient with 2x2 ordered dithering at band transitions
    for (let y = 0; y < FH; y++) {
      for (let x = 0; x < FW; x++) {
        const dither = (x + y) % 2 === 0;
        let sky = SKY_3;
        if (y < 40 || (y < 46 && dither)) sky = SKY_0;
        else if (y < 86 || (y < 92 && dither)) sky = SKY_1;
        else if (y < 126 || (y < 132 && dither)) sky = SKY_2;
        s.setPx(ox + x, y, sky);
      }
    }

    // 2. Deterministic 48-star constellation
    for (let i = 0; i < 48; i++) {
      const sx = (i * 37 + 11) % 124 + 2;
      const sy = (i * 53 + 7) % 122 + 3;
      const twinkle = (i + f) % 5 === 0;
      const col = i % 3 === 0 ? STAR_BRIGHT : i % 3 === 1 ? STAR_MID : STAR_DIM;
      s.setPx(ox + sx, sy, twinkle ? STAR_BRIGHT : col);
    }

    // 3. Three animated '+' 4-point starlight glints (REF-14)
    drawCrossGlint(ox + 46, 17, GLINT_ARMS[f], GLINT_WHITE);
    drawCrossGlint(ox + 105, 32, GLINT_ARMS[(f + 4) % FRAMES], GLINT_CYAN);
    drawCrossGlint(ox + 20, 64, GLINT_ARMS[(f + 8) % FRAMES], STAR_BRIGHT);

    // 4. Twin-tails (left and right flowing plumes with S-curve wind displacement)
    for (let y = 34; y < 148; y++) {
      const t = (y - 34) / 114;
      const sCurve = Math.round(wind * Math.pow(t, 1.2) + Math.sin(t * Math.PI * 2 + f * 0.5) * 1.5);
      const leftCenter = 36 - Math.round(t * 8) - Math.floor(sCurve * 0.7);
      const rightCenter = 92 + Math.round(t * 10) + sCurve;
      const halfW = Math.max(4, Math.round(11 * (1 - t * 0.45)));

      for (let dx = -halfW; dx <= halfW; dx++) {
        const col =
          Math.abs(dx) === halfW
            ? OUT_DARK
            : dx < -halfW + 3
              ? HAIR_HI
              : dx > halfW - 3
                ? HAIR_SH
                : HAIR_MID;
        s.setPx(ox + leftCenter + dx, y, col);
        s.setPx(ox + rightCenter + dx, y, col);
      }
    }

    // 5. Waist-up torso & nocturnal tunic (y=88..159)
    for (let y = 88; y < FH; y++) {
      const spread = Math.round((y - 88) * 0.35);
      const leftX = 36 - spread;
      const rightX = 92 + spread;
      for (let x = leftX; x <= rightX; x++) {
        const isEdge = x === leftX || x === rightX;
        const isFold = Math.abs(x - 64) === 16 || Math.abs(x - 64) === 26;
        s.setPx(ox + x, y, isEdge ? OUT_DARK : isFold ? TUNIC_FOLD : TUNIC_BG);
      }
    }
    // Exposed moonlit neck & collarbones (y=76..95)
    s.fillRect(ox + 54 + Math.floor(headDx / 2), 76, 20, 16, SKIN_SH);
    s.fillRect(ox + 56 + Math.floor(headDx / 2), 78, 16, 10, SKIN_LIT);
    s.fillRect(ox + 48, 90, 32, 2, HAIR_HI); // Moonlit collarbone highlight

    // Circular silver-blue arcane crest on chest (center 64, 118, r=13)
    s.fillEllipse(ox + 64, 118, 13, 13, CREST_BLUE);
    s.fillEllipse(ox + 64, 118, 10, 10, TUNIC_BG);
    s.fillRect(ox + 63, 106, 3, 24, CREST_HI);
    s.fillRect(ox + 52, 117, 24, 3, CREST_HI);

    // 6. Head, pointed elf ears, bangs & ahoge (y=24..80) with scanline shear for head tilt
    const hcx = 64 + headDx;
    const hcy = 54 + headDy;

    // Pointed elf ears protruding laterally
    s.fillRect(ox + hcx - 29, hcy - 2, 8, 5, SKIN_LIT);
    s.strokeRect(ox + hcx - 29, hcy - 2, 8, 5, OUT_DARK);
    s.fillRect(ox + hcx + 21, hcy - 2 + Math.floor(headDx / 2), 8, 5, SKIN_LIT);
    s.strokeRect(ox + hcx + 21, hcy - 2 + Math.floor(headDx / 2), 8, 5, OUT_DARK);

    // Oval head
    s.fillEllipse(ox + hcx, hcy, 22, 25, OUT_DARK);
    s.fillEllipse(ox + hcx, hcy, 20, 23, SKIN_LIT);
    // Low-angle chin shadow
    s.fillRect(ox + hcx - 10, hcy + 15, 20, 5, SKIN_SH);

    // Hair dome & wind-swept bangs
    s.fillEllipse(ox + hcx, hcy - 10, 22, 14, HAIR_MID);
    s.fillEllipse(ox + hcx - 3, hcy - 13, 16, 9, HAIR_HI);
    for (let bx = -18; bx <= 18; bx += 4) {
      const bangShift = Math.round(wind * 0.25);
      s.fillRect(ox + hcx + bx + bangShift, hcy - 12, 3, 11, bx < 0 ? HAIR_HI : HAIR_MID);
    }

    // Curved top ahoge (y=15..28) bending with wind
    for (let ay = 0; ay < 12; ay++) {
      const ax = ox + hcx - 2 + Math.round((ay / 12) * ahogeDx) + Math.round(Math.sin(ay * 0.4) * 2);
      s.fillRect(ax, hcy - 25 - ay, 3, 2, HAIR_HI);
      s.setPx(ax - 1, hcy - 25 - ay, OUT_DARK);
    }

    // 7. Eyes (Phase 1 half-lidded -> Phase 2 closing -> Phase 3/4 closed blink)
    const leftEyeX = ox + hcx - 12;
    const rightEyeX = ox + hcx + 5;
    const eyeY = hcy + 1;
    if (eyeMode === 0) {
      // Half-lidded calm gaze
      s.fillRect(leftEyeX, eyeY, 7, 2, OUT_DARK);
      s.fillRect(leftEyeX + 1, eyeY + 2, 5, 4, EYE_CYAN);
      s.fillRect(leftEyeX + 2, eyeY + 3, 2, 2, EYE_ICE);

      s.fillRect(rightEyeX, eyeY + Math.floor(headDx / 3), 7, 2, OUT_DARK);
      s.fillRect(rightEyeX + 1, eyeY + 2 + Math.floor(headDx / 3), 5, 4, EYE_CYAN);
      s.fillRect(rightEyeX + 2, eyeY + 3 + Math.floor(headDx / 3), 2, 2, EYE_ICE);
    } else if (eyeMode === 1) {
      // 75% closing
      s.fillRect(leftEyeX, eyeY + 1, 7, 2, OUT_DARK);
      s.fillRect(leftEyeX + 2, eyeY + 3, 3, 2, EYE_CYAN);

      s.fillRect(rightEyeX, eyeY + 1 + Math.floor(headDx / 3), 7, 2, OUT_DARK);
      s.fillRect(rightEyeX + 2, eyeY + 3 + Math.floor(headDx / 3), 3, 2, EYE_CYAN);
    } else {
      // Serene closed-eye blink (curved lash line)
      s.fillRect(leftEyeX, eyeY + 3, 7, 2, OUT_DARK);
      s.setPx(leftEyeX - 1, eyeY + 2, OUT_DARK);
      s.setPx(leftEyeX + 7, eyeY + 2, OUT_DARK);

      const ry = eyeY + 3 + Math.floor(headDx / 3);
      s.fillRect(rightEyeX, ry, 7, 2, OUT_DARK);
      s.setPx(rightEyeX - 1, ry - 1, OUT_DARK);
      s.setPx(rightEyeX + 7, ry - 1, OUT_DARK);
    }

    // Calm neutral mouth
    s.fillRect(ox + hcx - 2, hcy + 12, 5, 1, OUT_DARK);

    // 8. Bottom foreground swaying grass blades (y=132..159)
    const bladePositions = [4, 10, 16, 22, 28, 34, 94, 100, 106, 112, 118, 123];
    for (const bx of bladePositions) {
      for (let gy = 0; gy < 26; gy++) {
        const bend = Math.round((gy / 26) * grassDx * 2);
        s.fillRect(ox + bx + bend, FH - 1 - gy, 2, 1, GRASS_DARK);
      }
    }
  }

  const descriptor = {
    meta: {
      app: 'hermes-os-sprite-v1',
      version: '1.0.0',
      image: 'frieren-portrait.png',
      format: 'RGBA8888',
      size: { w: W, h: H },
      frameSize: { w: FW, h: FH },
      scale: 2,
    },
    animations: {
      wind_blink_loop: { row: 0, startCol: 0, frames: 12, fps: 10, loop: true },
      calm_gaze: { row: 0, startCol: 0, frames: 3, fps: 6, loop: true },
    },
  };

  return { png: encodeRgbaPng(W, H, s.data), descriptor };
}

// ============================================================================
// 3. KNIGHTS ISOMETRIC (288x960, 48x48 frames, 6 cols x 20 rows — REF-13)
// ============================================================================
function buildKnightsIsometric() {
  const FW = 48;
  const FH = 48;
  const COLS = 6;
  const ROWS = 20;
  const W = FW * COLS;
  const H = FH * ROWS;
  const s = createSurface(W, H);

  const ARCHETYPES = [
    {
      name: 'paladin',
      armor: hexToRgba('#E2E8F0'),
      shade: hexToRgba('#94A3B8'),
      crest: hexToRgba('#F87C18'),
      weapon: hexToRgba('#F59E0B'),
    },
    {
      name: 'vanguard',
      armor: hexToRgba('#334155'),
      shade: hexToRgba('#1E293B'),
      crest: hexToRgba('#10B981'),
      weapon: hexToRgba('#F59E0B'),
    },
    {
      name: 'lore_warden',
      armor: hexToRgba('#4F46E5'),
      shade: hexToRgba('#312E81'),
      crest: hexToRgba('#F4F6C2'),
      weapon: hexToRgba('#2CE5F2'),
    },
    {
      name: 'inquisitor',
      armor: hexToRgba('#27272A'),
      shade: hexToRgba('#18181B'),
      crest: hexToRgba('#EB4511'),
      weapon: hexToRgba('#E4E6EB'),
    },
    {
      name: 'artificer',
      armor: hexToRgba('#D97706'),
      shade: hexToRgba('#92400E'),
      crest: hexToRgba('#2CE5F2'),
      weapon: hexToRgba('#A8F040'),
    },
  ];

  const STATES = [
    { key: 'idle', frames: 4, fps: 6, loop: true },
    { key: 'cast', frames: 6, fps: 10, loop: true },
    { key: 'alert', frames: 4, fps: 8, loop: true },
    { key: 'barracks_rest', frames: 4, fps: 4, loop: true },
  ];

  const C_OUTLINE = hexToRgba('#08080B');
  const C_SHADOW = hexToRgba('#08080B', 180);
  const C_WHITE = hexToRgba('#F6F6F4');
  const C_CYAN = hexToRgba('#2CE5F2');
  const C_ORANGE = hexToRgba('#F87C18');
  const C_RED = hexToRgba('#EB4511');
  const C_MUTED = hexToRgba('#8A909E');

  const animations = {};

  ARCHETYPES.forEach((arch, archIdx) => {
    STATES.forEach((st, stIdx) => {
      const row = archIdx * 4 + stIdx;
      animations[`${arch.name}_${st.key}`] = {
        row,
        frames: st.frames,
        fps: st.fps,
        loop: st.loop,
      };

      for (let f = 0; f < st.frames; f++) {
        const ox = f * FW;
        const oy = row * FH;

        // 2:1 Isometric base drop shadow ellipse at y=39..44
        s.fillEllipse(ox + 24, oy + 41, 13, 4, C_SHADOW);

        // Cast state: glowing isometric diamond rune under feet
        if (st.key === 'cast') {
          const runeColor = f % 2 === 0 ? C_CYAN : C_ORANGE;
          s.strokeRect(ox + 12, oy + 38, 24, 6, runeColor);
          // Rising mana motes
          s.fillRect(ox + 10 + f * 3, oy + 32 - f * 4, 2, 2, C_CYAN);
          s.fillRect(ox + 35 - f * 2, oy + 30 - f * 3, 2, 2, C_ORANGE);
        }

        const restDrop = st.key === 'barracks_rest' ? 3 : 0;
        const bob = st.key === 'idle' ? (f === 1 || f === 2 ? -1 : 0) : st.key === 'cast' ? -2 : 0;
        const by = oy + 14 + restDrop + bob;

        // Legs / Boots
        s.fillRect(ox + 18, oy + 33, 5, 8, C_OUTLINE);
        s.fillRect(ox + 25, oy + 33, 5, 8, C_OUTLINE);

        // Armored Torso + 1px #08080B outline
        s.fillRect(ox + 15, by + 8, 18, 13, arch.armor);
        s.fillRect(ox + 15, by + 16, 18, 5, arch.shade);
        s.fillRect(ox + 21, by + 10, 6, 9, arch.crest);
        s.strokeRect(ox + 14, by + 7, 20, 15, C_OUTLINE);

        // Helm + Archetype Silhouette
        s.fillRect(ox + 17, by, 14, 9, arch.armor);
        s.fillRect(ox + 19, by + 4, 10, 2, arch.crest); // Visor / Goggles
        s.strokeRect(ox + 16, by - 1, 16, 10, C_OUTLINE);

        if (arch.name === 'paladin') {
          // Plume + Shield
          s.fillRect(ox + 22, by - 4 + (f % 2), 4, 3, arch.crest);
          s.fillRect(ox + 10, by + 9, 5, 10, C_WHITE);
          s.strokeRect(ox + 10, by + 9, 5, 10, C_OUTLINE);
        } else if (arch.name === 'vanguard') {
          // Winged dragoon horns
          s.fillRect(ox + 13, by - 3, 3, 4, arch.weapon);
          s.fillRect(ox + 32, by - 3, 3, 4, arch.weapon);
        } else if (arch.name === 'lore_warden') {
          // Levitating pixel grimoire on left
          s.fillRect(ox + 8, by + 8 - (f % 2), 6, 5, arch.crest);
          s.strokeRect(ox + 8, by + 8 - (f % 2), 6, 5, C_OUTLINE);
        } else if (arch.name === 'inquisitor') {
          // Pointed iron peak + vermilion cape
          s.fillRect(ox + 21, by - 4, 6, 3, arch.shade);
          s.fillRect(ox + 12, by + 9, 3, 12, arch.crest);
        } else if (arch.name === 'artificer') {
          // Dorsal brass gear rig
          s.fillRect(ox + 12, by + 5, 4, 8, arch.weapon);
          s.fillRect(ox + 32, by + 5, 4, 8, arch.weapon);
        }

        // Right-hand Weapon / Staff
        const weaponLift = st.key === 'cast' ? -3 - (f % 2) : st.key === 'barracks_rest' ? 2 : 0;
        s.fillRect(ox + 35, by + 2 + weaponLift, 3, 19, arch.weapon);
        s.strokeRect(ox + 34, by + 1 + weaponLift, 5, 21, C_OUTLINE);

        // Alert state: bouncing 9x11 [!] pixel box above head (y=2..13)
        if (st.key === 'alert') {
          const ay = oy + 2 + (f % 2);
          s.fillRect(ox + 20, ay, 9, 11, C_WHITE);
          s.strokeRect(ox + 20, ay, 9, 11, C_OUTLINE);
          s.fillRect(ox + 24, ay + 2, 2, 4, C_RED);
          s.fillRect(ox + 24, ay + 7, 2, 2, C_RED);
        }

        // Barracks rest state: drifting 'z' pixel
        if (st.key === 'barracks_rest') {
          const zy = oy + 8 - f * 2;
          s.fillRect(ox + 33 + f, zy, 3, 1, C_MUTED);
          s.setPx(ox + 34 + f, zy + 1, C_MUTED);
          s.fillRect(ox + 33 + f, zy + 2, 3, 1, C_MUTED);
        }
      }
    });
  });

  const descriptor = {
    meta: {
      app: 'hermes-os-sprite-v1',
      version: '1.0.0',
      image: 'knights-isometric.png',
      format: 'RGBA8888',
      size: { w: W, h: H },
      frameSize: { w: FW, h: FH },
      scale: 2,
    },
    animations,
  };

  return { png: encodeRgbaPng(W, H, s.data), descriptor };
}

// ============================================================================
// 4. GAME ART HELPERS — layered parts with a per-layer dark outline
// ============================================================================
// Every part (tails, legs, body, head, staff…) is painted on its own layer,
// outlined 1px (4-neighbour) and composited in order, so overlapping parts stay
// separated by a dark line — the chibi "sticker" look at 32×32.

/** Paints ASCII rows: each char is a palette key, '.' / unknown chars are transparent. */
function stampRows(s, x, y, rows, palette) {
  rows.forEach((row, dy) => {
    for (let dx = 0; dx < row.length; dx++) {
      const color = palette[row[dx]];
      if (color) s.setPx(x + dx, y + dy, color);
    }
  });
}

/** 1px outline around every opaque pixel (4-neighbour), drawn on transparent pixels only. */
function outlineSurface(s, color) {
  const { width, height, data } = s;
  const solid = (x, y) => x >= 0 && y >= 0 && x < width && y < height && data[(y * width + x) * 4 + 3] > 0;
  const targets = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (solid(x, y)) continue;
      if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) targets.push([x, y]);
    }
  }
  for (const [x, y] of targets) s.setPx(x, y, color);
}

/** Source-over composite of `src` onto `dst` at (dx, dy) with an extra alpha multiplier. */
function compositeSurface(dst, src, dx = 0, dy = 0, alphaMul = 1) {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const a = (src.data[si + 3] / 255) * alphaMul;
      if (a <= 0) continue;
      const tx = x + dx;
      const ty = y + dy;
      if (tx < 0 || ty < 0 || tx >= dst.width || ty >= dst.height) continue;
      const di = (ty * dst.width + tx) * 4;
      const da = dst.data[di + 3] / 255;
      const outA = a + da * (1 - a);
      for (let c = 0; c < 3; c++) {
        dst.data[di + c] = Math.round((src.data[si + c] * a + dst.data[di + c] * da * (1 - a)) / outA);
      }
      dst.data[di + 3] = Math.round(outA * 255);
    }
  }
}

/** Frame painter: `layer(fn, { outline, alpha })` paints fn on a fresh layer and composites it. */
function createLayeredFrame(w, h, outlineColor) {
  const frame = createSurface(w, h);
  const layer = (draw, { outline = true, alpha = 1 } = {}) => {
    const l = createSurface(w, h);
    draw(l);
    if (outline) outlineSurface(l, outlineColor);
    compositeSurface(frame, l, 0, 0, alpha);
  };
  return { frame, layer };
}

/** Bresenham line; `shade` (optional) paints a second pixel to the right (steep) or below (shallow). */
function drawLine(s, x0, y0, x1, y1, color, shade) {
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  const steep = dy >= dx;
  let err = dx - dy;
  let x = x0;
  let y = y0;
  for (;;) {
    s.setPx(x, y, color);
    if (shade) {
      if (steep) s.setPx(x + 1, y, shade);
      else s.setPx(x, y + 1, shade);
    }
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
}

/** Multiplies the alpha of every pixel (death fades). */
function fadeSurface(s, factor) {
  for (let i = 3; i < s.data.length; i += 4) s.data[i] = Math.round(s.data[i] * factor);
}

/** Replaces every opaque pixel's colour, keeping alpha (white hit-flash). */
function flashSurface(s, color, mix = 1) {
  for (let i = 0; i < s.data.length; i += 4) {
    if (s.data[i + 3] === 0) continue;
    for (let c = 0; c < 3; c++) s.data[i + c] = Math.round(s.data[i + c] * (1 - mix) + color[c] * mix);
  }
}

/** Copies a frame surface into a sheet surface at (ox, oy), alpha included. */
function blitSurface(sheet, src, ox, oy) {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const di = ((oy + y) * sheet.width + (ox + x)) * 4;
      for (let c = 0; c < 4; c++) sheet.data[di + c] = src.data[si + c];
    }
  }
}

// ============================================================================
// 5. FRIEREN CHIBI (192x192, 32x32 frames, 6 cols x 6 rows — game party lead)
// ============================================================================
// Faces RIGHT. Silhouette first: long silver-white twin tails, pointed ears,
// staff longer than her body (dark-red shaft, gold crescent head, red orb,
// red ribbon). Then colour: green eyes, red drop earrings, white capelet/tunic
// with gold trim, black/white striped collar, black belt + tights, brown boots.
const CHIBI = {
  out: hexToRgba('#1C1826'),
  hairHi: hexToRgba('#FFFFFF'),
  hair: hexToRgba('#E4E8F2'),
  hairSh: hexToRgba('#B4BCD2'),
  hairDk: hexToRgba('#8790AE'),
  skin: hexToRgba('#FFE6D5'),
  skinSh: hexToRgba('#F2BCA4'),
  blush: hexToRgba('#F7A09A'),
  eye: hexToRgba('#45B26B'),
  eyeDk: hexToRgba('#1D6A43'),
  eyeHi: hexToRgba('#EFFFF4'),
  mouth: hexToRgba('#B2574E'),
  red: hexToRgba('#D7263D'),
  redDk: hexToRgba('#8E1A2B'),
  cloth: hexToRgba('#FBFBF8'),
  clothSh: hexToRgba('#D3D9E5'),
  clothDk: hexToRgba('#A3ABC0'),
  gold: hexToRgba('#F2C04A'),
  goldDk: hexToRgba('#B5832A'),
  goldHi: hexToRgba('#FFE9A3'),
  black: hexToRgba('#272330'),
  blackHi: hexToRgba('#463F57'),
  boot: hexToRgba('#8B5631'),
  bootDk: hexToRgba('#5B341C'),
  staff: hexToRgba('#962C37'),
  staffDk: hexToRgba('#5E1521'),
  orb: hexToRgba('#E8303A'),
  orbHi: hexToRgba('#FF9C9C'),
  orbCore: hexToRgba('#FFF1EC'),
  glow: hexToRgba('#FF6A5A', 150),
  glowSoft: hexToRgba('#FFB0A0', 90),
  spark: hexToRgba('#FFF4C8'),
};

const CHIBI_PAL = {
  W: CHIBI.hairHi,
  h: CHIBI.hair,
  H: CHIBI.hairSh,
  S: CHIBI.hairDk,
  k: CHIBI.skin,
  K: CHIBI.skinSh,
  p: CHIBI.blush,
  e: CHIBI.out,
  g: CHIBI.eye,
  G: CHIBI.eyeDk,
  l: CHIBI.eyeHi,
  m: CHIBI.mouth,
  r: CHIBI.red,
  R: CHIBI.redDk,
  w: CHIBI.cloth,
  c: CHIBI.clothSh,
  C: CHIBI.clothDk,
  y: CHIBI.gold,
  Y: CHIBI.goldDk,
  b: CHIBI.black,
  B: CHIBI.blackHi,
  n: CHIBI.boot,
  N: CHIBI.bootDk,
  o: CHIBI.orb,
  O: CHIBI.orbHi,
};

// Head + ears, 21×13, fills only (the layer outline adds the dark edge).
// Cols 0-4: left ear (long, points back-left) + red drop earring; 5-17: hair/face; 18-20: far ear tip.
const CHIBI_HEAD = [
  '.........WWhhh.......',
  '.......WWWhhhhhH.....',
  '......WWhhhhhhhhH....',
  '.....WhhhhhhhhhhhH...',
  '.....hhhhhhhhhhhhH...',
  '.....hhHhhhhhhhhhH..k',
  'kk...hHhHkHHHkHHhH.kk',
  '.kkkkhHhkkkkHkkkkHkK.',
  '...KkhHhkkkkkkkkkH...',
  '...r.hHhkkkkkkkkkH...',
  '...R.HhHkkkkkkkkkH...',
  '.....HhH..KKKKK..H...',
  '.....Hh..........H...',
];

// Torso (collar, capelet, belt, skirt), 11×8, drawn at (9, 19) when standing.
const CHIBI_TORSO = [
  '....bwbwbw..',
  '...cwwwywwc.',
  '..cwwwwwwwwc',
  '..yyyyyyyyyy',
  '...bbbbybbb.',
  '...wwwwwwwc.',
  '..cwwwwwwwwc',
  '.yyyyyyyyyyy',
];

// Sitting torso: the skirt drapes forward over the lap (legs drawn separately).
const CHIBI_TORSO_SIT = [
  '....bwbwbw....',
  '...cwwwywwc...',
  '..cwwwwwwwwc..',
  '..yyyyyyyyyy..',
  '...bbbbybbbb..',
  '..cwwwwwwwwwc.',
  '.cwwwwwwwwwwwc',
  'yyyyyyyyyyyyyy',
];

// Gold crescent cradling the red orb, 8×6, centred over a 2px shaft.
const CHIBI_CRESCENT = [
  'y......y',
  'Yy.OO.yY',
  'yYooooYy',
  '.yYooYy.',
  '..yYYy..',
  '...yy...',
];

const CHIBI_EYES = {
  open: { left: ['ee', 'lG', 'gg'], right: ['ee', 'lG', 'gg'], dx: [9, 13], dy: 7 },
  focus: { left: ['ee', 'gG'], right: ['ee', 'gG'], dx: [9, 13], dy: 8 },
  blink: { left: ['ee'], right: ['ee'], dx: [9, 13], dy: 9 },
  happy: { left: ['.e.', 'e.e'], right: ['.e.', 'e.e'], dx: [8, 13], dy: 8 },
};

/**
 * One twin tail hanging from `anchorX` (the edge nearest the head) at `topY`.
 * side 'left' grows/drifts to the left, 'right' to the right; `lift` floats the tip up (hops).
 */
function drawChibiTail(s, anchorX, topY, length, sway, side, lift = 0) {
  const out = side === 'left' ? -1 : 1;
  for (let i = 0; i < length; i++) {
    const t = i / Math.max(1, length - 1);
    const w = t < 0.08 ? 2 : t < 0.2 ? 3 : t < 0.66 ? 4 : t < 0.86 ? 3 : t < 0.95 ? 2 : 1;
    const drift = Math.round(out * (0.8 * t + Math.sin(t * Math.PI) * 1.3 + lift * t * t * 1.5) + sway * t * t);
    const y = topY + i - Math.round(lift * t * t * 2.5);
    const inner = anchorX + drift;
    const x0 = side === 'left' ? inner - w + 1 : inner;
    for (let k = 0; k < w; k++) {
      const color = k === 0 ? CHIBI.hairHi : k === w - 1 ? CHIBI.hairSh : CHIBI.hair;
      s.setPx(x0 + k, y, color);
    }
    if (w === 4 && i % 6 === 3) s.setPx(x0 + 2, y, CHIBI.hairSh);
  }
}

function drawChibiStaff(s, top, bottom) {
  const [tx, ty] = top;
  const [bx, by] = bottom;
  drawLine(s, tx, ty, bx, by, CHIBI.staff, CHIBI.staffDk);
  stampRows(s, tx - 3, ty - 6, CHIBI_CRESCENT, CHIBI_PAL);
}

function drawChibiRibbon(s, top, flutter) {
  const [tx, ty] = top;
  // Bow knotted under the crescent, two tails fluttering behind (to the right).
  s.setPx(tx - 1, ty + 1, CHIBI.red);
  s.setPx(tx + 2, ty + 1, CHIBI.red);
  s.setPx(tx + 3, ty + 1 + flutter, CHIBI.red);
  s.setPx(tx + 3, ty + 2 + flutter, CHIBI.redDk);
  s.setPx(tx + 4, ty + 3 + flutter, CHIBI.red);
  s.setPx(tx + 2, ty + 2, CHIBI.redDk);
}

function drawChibiGlow(s, cx, cy, level) {
  if (level <= 0) return;
  const r = level === 1 ? 3 : level === 2 ? 5 : 7;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > r) continue;
      s.setPx(cx + dx, cy + dy, d > r - 1.5 ? CHIBI.glowSoft : CHIBI.glow);
    }
  }
}

function drawSparkle(s, cx, cy, size, color = CHIBI.spark) {
  s.setPx(cx, cy, color);
  for (let d = 1; d <= size; d++) {
    s.setPx(cx - d, cy, color);
    s.setPx(cx + d, cy, color);
    s.setPx(cx, cy - d, color);
    s.setPx(cx, cy + d, color);
  }
}

const CHIBI_REST_STAFF = { top: [25, 7], bottom: [25, 31] };

/**
 * Paints one chibi frame (32×32, ground at y=31, facing right).
 * opts: bob (head+torso dy), legs {back:[dx,lift], front:[dx,lift]} | 'crouch' | 'tuck' | 'sit',
 * tailSway, tailLift, eyes, mouth, staff {top,bottom}, hand [x,y], glow (0-3), sparkles [[x,y,size]].
 */
function drawChibiFrame(opts = {}) {
  const {
    bob = 0,
    legs = { back: [0, 0], front: [0, 0] },
    tailSway = 0,
    tailLift = 0,
    eyes = 'open',
    mouth = 'neutral',
    staff = CHIBI_REST_STAFF,
    hand = [24, 23],
    staffBehind = false,
    glow = 0,
    sparkles = [],
    ribbonFlutter = 0,
  } = opts;
  const sitting = legs === 'sit';
  const { frame, layer } = createLayeredFrame(32, 32, CHIBI.out);
  const hx = 3;
  const hy = 6 + bob;

  const paintStaff = () =>
    layer((s) => {
      drawChibiStaff(s, staff.top, staff.bottom);
      drawChibiRibbon(s, staff.top, ribbonFlutter);
    });
  if (staffBehind) paintStaff();

  // 1. Twin tails (behind the body): near tail hangs left of the head, far tail behind the body.
  layer((s) => {
    drawChibiTail(s, hx + 5, hy + 1, sitting ? 17 : 22, -tailSway, 'left', tailLift);
    drawChibiTail(s, hx + 16, hy + 2, sitting ? 15 : 20, tailSway, 'right', tailLift);
  });

  // 2. Legs: black tights + brown boots (toes point right).
  layer((s) => {
    const legTop = 27 + bob;
    const drawLeg = (hipX, dx, lift, back) => {
      const footX = hipX + dx;
      const bootTop = 29 - lift;
      for (let y = legTop; y < bootTop; y++) {
        const t = (y - legTop + 1) / Math.max(1, bootTop - legTop);
        const lx = hipX + Math.round(dx * t);
        s.fillRect(lx, y, 2, 1, back ? CHIBI.black : CHIBI.blackHi);
        s.setPx(lx, y, CHIBI.black);
      }
      s.fillRect(footX - 1, bootTop, 3, 2, back ? CHIBI.bootDk : CHIBI.boot);
      s.fillRect(footX - 1, bootTop + 2, 4, 1, CHIBI.bootDk);
    };
    if (sitting) {
      // Legs stretched forward along the ground, boots toes-up at the right.
      s.fillRect(18, 29, 7, 1, CHIBI.blackHi);
      s.fillRect(18, 30, 7, 1, CHIBI.black);
      s.fillRect(25, 27, 2, 4, CHIBI.boot);
      s.fillRect(27, 26, 1, 4, CHIBI.bootDk);
      s.setPx(26, 26, CHIBI.boot);
    } else if (legs === 'crouch') {
      s.fillRect(11, 27, 3, 1, CHIBI.black);
      s.fillRect(15, 27, 3, 1, CHIBI.blackHi);
      s.fillRect(10, 28, 3, 2, CHIBI.bootDk);
      s.fillRect(10, 30, 4, 1, CHIBI.bootDk);
      s.fillRect(16, 28, 3, 2, CHIBI.boot);
      s.fillRect(16, 30, 4, 1, CHIBI.bootDk);
    } else if (legs === 'tuck') {
      s.fillRect(12, legTop, 2, 1, CHIBI.black);
      s.fillRect(15, legTop, 2, 1, CHIBI.blackHi);
      s.fillRect(11, legTop + 1, 3, 2, CHIBI.bootDk);
      s.fillRect(15, legTop + 1, 3, 2, CHIBI.boot);
    } else {
      drawLeg(12, legs.back[0], legs.back[1], true);
      drawLeg(15, legs.front[0], legs.front[1], false);
    }
  });

  // 3. Torso (striped collar, capelet with gold trim, black belt, skirt with gold hem).
  layer((s) => {
    if (sitting) stampRows(s, 7, 19 + bob, CHIBI_TORSO_SIT, CHIBI_PAL);
    else stampRows(s, 8, 19 + bob, CHIBI_TORSO, CHIBI_PAL);
  });

  // 4. Head, ears, eyes, mouth.
  layer((s) => {
    stampRows(s, hx, hy, CHIBI_HEAD, CHIBI_PAL);
    const eye = CHIBI_EYES[eyes] ?? CHIBI_EYES.open;
    stampRows(s, hx + eye.dx[0], hy + eye.dy, eye.left, CHIBI_PAL);
    stampRows(s, hx + eye.dx[1], hy + eye.dy, eye.right, CHIBI_PAL);
    s.setPx(hx + 8, hy + 10, CHIBI.blush);
    s.setPx(hx + 15, hy + 10, CHIBI.blush);
    if (mouth === 'happy') s.fillRect(hx + 11, hy + 10, 2, 1, CHIBI.mouth);
    else if (mouth === 'open') s.setPx(hx + 12, hy + 10, CHIBI.out);
    else s.setPx(hx + 12, hy + 10, CHIBI.mouth);
  });

  // 5. Staff (+ ribbon) in front of the body, unless planted behind her.
  if (!staffBehind) paintStaff();

  // 6. Front arm (white sleeve) + hand gripping the staff.
  if (hand) {
    layer((s) => {
      const [ax, ay] = hand;
      drawLine(s, 18, 20 + bob, ax - 1, ay, CHIBI.cloth, CHIBI.clothSh);
      s.fillRect(ax, ay, 2, 2, CHIBI.skin);
      s.setPx(ax + 1, ay + 1, CHIBI.skinSh);
    });
  }

  // 7. Effects (no outline): orb glow + sparkles, then the orb re-stamped bright on top.
  if (glow > 0 || sparkles.length > 0) {
    layer(
      (s) => {
        if (glow > 0) drawChibiGlow(s, staff.top[0], staff.top[1] - 4, glow);
        for (const [sx, sy, size] of sparkles) drawSparkle(s, sx, sy, size);
      },
      { outline: false },
    );
  }
  if (glow > 0) {
    layer(
      (s) => {
        stampRows(s, staff.top[0] - 3, staff.top[1] - 6, CHIBI_CRESCENT, {
          ...CHIBI_PAL,
          o: CHIBI.orbHi,
          O: CHIBI.orbCore,
        });
      },
      { outline: false },
    );
  }
  return frame;
}

function buildFrierenChibi() {
  const FW = 32;
  const FH = 32;
  const COLS = 6;
  const ROWS = 6;
  const W = FW * COLS;
  const H = FH * ROWS;
  const sheet = createSurface(W, H);
  const put = (row, col, frame) => blitSurface(sheet, frame, col * FW, row * FH);

  // Row 0: idle (4 frames) — breathing bob, tails sway, ribbon flutters.
  const IDLE_BOB = [0, 0, 1, 1];
  const IDLE_SWAY = [0, 1, 1, 0];
  for (let f = 0; f < 4; f++) {
    put(
      0,
      f,
      drawChibiFrame({
        bob: IDLE_BOB[f],
        tailSway: IDLE_SWAY[f],
        hand: [24, 23 + IDLE_BOB[f]],
        ribbonFlutter: f % 2,
      }),
    );
  }

  // Row 1: walk (6 frames) — contact / down / passing, then mirrored; staff carried.
  const WALK = [
    { back: [-2, 0], front: [2, 0], bob: 0 },
    { back: [-1, 0], front: [1, 0], bob: 1 },
    { back: [0, 2], front: [0, 0], bob: 0 },
    { back: [2, 0], front: [-2, 0], bob: 0 },
    { back: [1, 0], front: [-1, 0], bob: 1 },
    { back: [0, 0], front: [0, 2], bob: 0 },
  ];
  WALK.forEach((step, f) => {
    put(
      1,
      f,
      drawChibiFrame({
        bob: step.bob,
        legs: { back: step.back, front: step.front },
        tailSway: f % 3 === 1 ? -2 : -1,
        hand: [24, 23 + step.bob],
        staff: { top: [25, 7 + step.bob], bottom: [25, 30 + step.bob] },
        ribbonFlutter: f % 2,
      }),
    );
  });

  // Row 2: cast (6 frames, no loop) — staff swung up and forward, red orb glows and bursts.
  const RAISED = { top: [27, 7], bottom: [15, 29] };
  const CAST = [
    { staff: { top: [24, 8], bottom: [26, 31] }, hand: [24, 23], glow: 0 },
    { staff: { top: [26, 7], bottom: [22, 31] }, hand: [23, 20], glow: 0 },
    { staff: RAISED, hand: [21, 18], glow: 1 },
    { staff: RAISED, hand: [21, 18], glow: 2, sparkles: [[30, 9, 1]] },
    {
      staff: RAISED,
      hand: [21, 18],
      glow: 3,
      mouth: 'open',
      sparkles: [
        [30, 1, 1],
        [29, 12, 1],
      ],
    },
    { staff: RAISED, hand: [21, 18], glow: 2, sparkles: [[30, 12, 0]] },
  ];
  CAST.forEach((c, f) => {
    put(2, f, drawChibiFrame({ ...c, eyes: 'focus', tailSway: f >= 2 ? -1 : 0, ribbonFlutter: f >= 3 ? 1 : 0 }));
  });

  // Row 3: victory (6 frames, no loop) — little hop, staff thrust up, happy eyes, sparkles.
  const THRUST = { top: [26, 7], bottom: [19, 31] };
  const VICTORY = [
    { bob: 0 },
    { bob: 1, legs: 'crouch', tailLift: 1 },
    { bob: -2, legs: { back: [0, 2], front: [0, 2] }, mouth: 'open', tailLift: 2, up: true },
    { bob: -2, legs: { back: [0, 2], front: [0, 2] }, mouth: 'open', tailLift: 2, up: true, sparkles: [[30, 3, 1]] },
    { bob: 1, legs: 'crouch' },
    {
      bob: 0,
      up: true,
      sparkles: [
        [30, 3, 1],
        [3, 5, 1],
        [30, 13, 0],
      ],
    },
  ];
  VICTORY.forEach((v, f) => {
    put(
      3,
      f,
      drawChibiFrame({
        bob: v.bob,
        legs: v.legs,
        eyes: 'happy',
        mouth: v.mouth ?? 'happy',
        tailLift: v.tailLift ?? 0,
        staff: v.up ? THRUST : CHIBI_REST_STAFF,
        hand: v.up ? [22, 18 + Math.max(0, v.bob)] : [24, 23 + v.bob],
        glow: v.sparkles ? 1 : 0,
        sparkles: v.sparkles ?? [],
        ribbonFlutter: f % 2,
      }),
    );
  });

  // Row 4: hop (4 frames, no loop) — crouch, take-off, tucked in the air, land. The arc is done in code.
  const HOP = [
    { bob: 2, legs: 'crouch', tailLift: 1, staffDy: 2 },
    { bob: -1, legs: { back: [0, 0], front: [0, 0] }, tailLift: 0, staffDy: -1 },
    { bob: -1, legs: 'tuck', tailLift: 3, staffDy: -1 },
    { bob: 1, legs: 'crouch', tailLift: 0, staffDy: 1 },
  ];
  HOP.forEach((h, f) => {
    put(
      4,
      f,
      drawChibiFrame({
        bob: h.bob,
        legs: h.legs,
        tailLift: h.tailLift,
        staff: { top: [25, 7 + h.staffDy], bottom: [25, 31 + h.staffDy] },
        hand: [24, 23 + h.bob],
        ribbonFlutter: h.tailLift > 1 ? 1 : 0,
      }),
    );
  });

  // Row 5: sit (4 frames) — sitting on the ground, legs forward, staff planted behind her.
  const SIT_BOB = [0, 0, 1, 1];
  const SIT_SWAY = [0, 1, 1, 0];
  for (let f = 0; f < 4; f++) {
    put(
      5,
      f,
      drawChibiFrame({
        bob: 5 + SIT_BOB[f],
        legs: 'sit',
        tailSway: SIT_SWAY[f],
        staff: { top: [4, 9], bottom: [4, 31] },
        staffBehind: true,
        hand: null,
        ribbonFlutter: f >= 2 ? 1 : 0,
      }),
    );
  }

  const descriptor = {
    meta: {
      app: 'hermes-os-sprite-v1',
      version: '1.0.0',
      image: 'frieren-chibi.png',
      format: 'RGBA8888',
      size: { w: W, h: H },
      frameSize: { w: FW, h: FH },
      scale: 2,
    },
    animations: {
      idle: { row: 0, frames: 4, fps: 5, loop: true },
      walk: { row: 1, frames: 6, fps: 10, loop: true },
      cast: { row: 2, frames: 6, fps: 10, loop: false },
      victory: { row: 3, frames: 6, fps: 8, loop: false },
      hop: { row: 4, frames: 4, fps: 10, loop: false },
      sit: { row: 5, frames: 4, fps: 3, loop: true },
    },
  };

  return { png: encodeRgbaPng(W, H, sheet.data), descriptor };
}

// ============================================================================
// 6. TOWN PROPS (atlas, side-view street, every prop ≤ 32px tall natively)
// ============================================================================
// Palette after the village reference: cobblestone greys, warm timber browns,
// slate-blue and red-tile roofs, round leafy greens, warm lit windows.
const TOWN = {
  out: CHIBI.out,
  cobbleHi: hexToRgba('#BDBEC6'),
  cobble: hexToRgba('#9C9DA7'),
  cobbleSh: hexToRgba('#7B7C87'),
  mortar: hexToRgba('#4F505B'),
  timberHi: hexToRgba('#B07A47'),
  timber: hexToRgba('#8A5A33'),
  timberSh: hexToRgba('#66401F'),
  timberDk: hexToRgba('#4A2D16'),
  plaster: hexToRgba('#F0E4C9'),
  plasterSh: hexToRgba('#D6C5A2'),
  slateHi: hexToRgba('#7B98BF'),
  slate: hexToRgba('#5A779F'),
  slateSh: hexToRgba('#425C82'),
  slateDk: hexToRgba('#31476A'),
  tileHi: hexToRgba('#DB6D55'),
  tile: hexToRgba('#BC4A3B'),
  tileSh: hexToRgba('#923428'),
  tileDk: hexToRgba('#6E261E'),
  leafHi: hexToRgba('#8BCB6C'),
  leaf: hexToRgba('#62A852'),
  leafSh: hexToRgba('#468A40'),
  leafDk: hexToRgba('#2F6431'),
  stoneHi: hexToRgba('#D2CBBB'),
  stone: hexToRgba('#B0A895'),
  stoneSh: hexToRgba('#8E8673'),
  stoneDk: hexToRgba('#6B6455'),
  glass: hexToRgba('#34415F'),
  lit: hexToRgba('#FFD47C'),
  litSh: hexToRgba('#F0A94A'),
  canvas: hexToRgba('#F3E9D2'),
  canvasSh: hexToRgba('#D9CBAE'),
  stripe: hexToRgba('#C94A3C'),
  stripeSh: hexToRgba('#9E3328'),
  dark: hexToRgba('#3A2C2A'),
  fireCore: hexToRgba('#FFF0A0'),
  fire: hexToRgba('#FFB43C'),
  fireSh: hexToRgba('#EC5A2C'),
  ember: hexToRgba('#A8321E'),
  iron: hexToRgba('#3C3C4A'),
  ironHi: hexToRgba('#62627A'),
  gold: CHIBI.gold,
  goldDk: CHIBI.goldDk,
  apple: hexToRgba('#D8343A'),
  bread: hexToRgba('#D99A4E'),
  magic: hexToRgba('#9A86F2'),
  magicHi: hexToRgba('#D4CAFF'),
  water: hexToRgba('#4F78B0'),
  rope: hexToRgba('#C8A878'),
  page: hexToRgba('#FAF3DD'),
};

/** Trapezoid fill: row y spans [x0(y), x1(y)] interpolated from top (tx0..tx1) to bottom (bx0..bx1). */
function fillTrapezoid(s, y0, y1, tx0, tx1, bx0, bx1, colorAt) {
  for (let y = y0; y <= y1; y++) {
    const t = y1 === y0 ? 1 : (y - y0) / (y1 - y0);
    const a = Math.round(tx0 + (bx0 - tx0) * t);
    const b = Math.round(tx1 + (bx1 - tx1) * t);
    for (let x = a; x <= b; x++) s.setPx(x, y, colorAt(x, y, a, b));
  }
}

/** Tiled roof: horizontal courses every 2 rows with staggered seams (tiles or slates). */
function roofColor(pal, ridgeY) {
  return (x, y, a, b) => {
    if (y <= ridgeY) return pal.dk;
    const course = Math.floor((y - ridgeY - 1) / 2);
    const rowInCourse = (y - ridgeY - 1) % 2;
    if (rowInCourse === 1 && (x + course * 2) % 4 === 0) return pal.sh;
    if (rowInCourse === 1) return pal.mid;
    if (x === a) return pal.sh;
    return (x + course * 2) % 4 === 1 ? pal.hi : pal.mid;
  };
}

const TILE_ROOF = { hi: TOWN.tileHi, mid: TOWN.tile, sh: TOWN.tileSh, dk: TOWN.tileDk };
const SLATE_ROOF = { hi: TOWN.slateHi, mid: TOWN.slate, sh: TOWN.slateSh, dk: TOWN.slateDk };

/** Ashlar stone wall pattern with mortar lines. */
function stoneWall(s, x0, y0, w, h, pal = TOWN) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const course = Math.floor(y / 3);
      const seam = (x + (course % 2) * 3) % 6 === 0;
      const bed = y % 3 === 2;
      let c = pal.stone;
      if (bed || seam) c = pal.stoneSh;
      else if (y % 3 === 0) c = pal.stoneHi;
      s.setPx(x0 + x, y0 + y, c);
    }
  }
}

const TRANSPARENT = [0, 0, 0, 0];

function litWindow(s, x, y, w, h, arched = false) {
  s.fillRect(x, y, w, h, TOWN.lit);
  s.fillRect(x, y + h - 2, w, 2, TOWN.litSh);
  s.fillRect(x + Math.floor(w / 2), y, 1, h, TOWN.timberDk);
  s.fillRect(x, y + Math.floor(h / 2), w, 1, TOWN.timberDk);
  if (arched) {
    s.setPx(x, y, TRANSPARENT);
    s.setPx(x + w - 1, y, TRANSPARENT);
  }
}

function drawGroundTile(s) {
  // 32×8 tileable cobblestone street: lit curb row, two staggered courses of rounded stones.
  s.fillRect(0, 0, 32, 8, TOWN.mortar);
  s.fillRect(0, 0, 32, 1, TOWN.cobbleHi);
  const course = (y0, h, seams) => {
    for (let i = 0; i < seams.length; i++) {
      const a = seams[i] + 1;
      const b = (i + 1 < seams.length ? seams[i + 1] : seams[0] + 32) - 1;
      for (let x = a; x <= b; x++) {
        for (let y = y0; y < y0 + h; y++) {
          const corner = (x === a || x === b) && (y === y0 || y === y0 + h - 1);
          if (corner) continue;
          const c = y === y0 ? TOWN.cobbleHi : y === y0 + h - 1 ? TOWN.cobbleSh : TOWN.cobble;
          s.setPx(((x % 32) + 32) % 32, y, c);
        }
      }
    }
  };
  course(1, 3, [0, 7, 13, 20, 26]);
  course(5, 3, [3, 10, 16, 23, 29]);
}

function drawTent(s, layer) {
  layer((l) => {
    // A-frame canvas, lit left half / shaded right half, red scalloped hem.
    fillTrapezoid(l, 3, 18, 11, 12, 1, 22, (x) => (x <= 11 ? TOWN.canvas : TOWN.canvasSh));
    for (let x = 1; x <= 22; x++) l.setPx(x, 18, x % 3 === 0 ? TOWN.stripeSh : TOWN.stripe);
    for (let x = 2; x <= 21; x += 3) l.setPx(x, 17, TOWN.stripe);
    // Dark entrance with a tied-back flap.
    fillTrapezoid(l, 9, 18, 11, 12, 8, 15, () => TOWN.dark);
    for (let y = 10; y <= 17; y++) l.setPx(16 - Math.floor((y - 9) / 3), y, TOWN.canvasSh);
    // Pole + pennant.
    l.fillRect(11, 1, 2, 2, TOWN.timberSh);
  });
  layer((l) => {
    l.fillRect(13, 1, 3, 1, TOWN.stripe);
    l.fillRect(13, 2, 2, 1, TOWN.stripeSh);
  });
}

function drawCampfireFrame(s, layer, f) {
  const FLAME_H = [7, 8, 6, 8];
  const TIP = [0, 1, -1, 0];
  // Flames (no outline: they glow).
  layer(
    (l) => {
      const h = FLAME_H[f];
      const base = 8;
      for (let i = 0; i < h; i++) {
        const t = i / h;
        const half = Math.max(0, Math.round((1 - t) * 3.2));
        const cx = 6 + Math.round(TIP[f] * t);
        for (let dx = -half; dx <= half; dx++) {
          const edge = Math.abs(dx) === half;
          const c = edge ? TOWN.fireSh : Math.abs(dx) <= half - 2 && t < 0.6 ? TOWN.fireCore : TOWN.fire;
          l.setPx(cx + dx, base - i, c);
        }
      }
      // Rising spark.
      l.setPx(4 + ((f * 3) % 5), 1 + (f % 2), TOWN.fire);
    },
    { outline: false },
  );
  // Logs + stone ring (outlined, in front of the flame base).
  layer((l) => {
    drawLine(l, 2, 10, 9, 8, TOWN.timber, TOWN.timberSh);
    drawLine(l, 3, 8, 10, 10, TOWN.timberHi, TOWN.timberSh);
    for (const x of [1, 4, 7, 10]) {
      l.fillRect(x, 10, 2, 1, TOWN.cobble);
      l.setPx(x, 10, TOWN.cobbleHi);
    }
  });
}

function drawCottage(s, layer) {
  // Chimney behind the roof.
  layer((l) => {
    stoneWall(l, 21, 1, 4, 7);
    l.fillRect(21, 1, 4, 1, TOWN.stoneDk);
  });
  // Walls: plaster with timber framing, lit window, door, stone footing.
  layer((l) => {
    l.fillRect(3, 14, 26, 15, TOWN.plaster);
    l.fillRect(3, 25, 26, 4, TOWN.plasterSh);
    for (const x of [3, 15, 28]) l.fillRect(x, 14, 1, 15, TOWN.timberSh);
    l.fillRect(3, 14, 26, 1, TOWN.timberSh);
    l.fillRect(3, 21, 26, 1, TOWN.timberSh);
    drawLine(l, 4, 20, 9, 15, TOWN.timberSh);
    drawLine(l, 27, 20, 22, 15, TOWN.timberSh);
    litWindow(l, 7, 16, 5, 4);
    l.fillRect(18, 22, 5, 7, TOWN.timber);
    l.fillRect(18, 22, 5, 1, TOWN.timberDk);
    l.fillRect(20, 23, 1, 6, TOWN.timberSh);
    l.setPx(21, 26, TOWN.gold);
    litWindow(l, 24, 23, 3, 3);
    l.fillRect(3, 29, 26, 1, TOWN.stoneSh);
  });
  // Red-tile roof (trapezoid seen from the long side) with a dark ridge cap.
  layer((l) => {
    fillTrapezoid(l, 4, 13, 6, 25, 1, 30, roofColor(TILE_ROOF, 4));
  });
}

function drawWell(s, layer) {
  layer((l) => {
    // Posts + crossbar, rope and bucket.
    l.fillRect(2, 5, 2, 8, TOWN.timber);
    l.fillRect(14, 5, 2, 8, TOWN.timber);
    l.fillRect(2, 5, 1, 8, TOWN.timberHi);
    l.fillRect(4, 5, 10, 1, TOWN.timberSh);
  });
  layer((l) => {
    l.fillRect(8, 7, 1, 2, TOWN.rope);
    l.fillRect(7, 9, 3, 2, TOWN.timber);
    l.fillRect(7, 9, 3, 1, TOWN.iron);
  });
  // Stone ring with a lit rim and a dark water mouth.
  layer((l) => {
    l.fillRect(1, 13, 16, 6, TOWN.stone);
    stoneWall(l, 1, 14, 16, 5);
    l.fillRect(1, 13, 16, 1, TOWN.stoneHi);
  });
  // Little slate roof.
  layer((l) => {
    fillTrapezoid(l, 1, 3, 5, 12, 1, 16, roofColor(SLATE_ROOF, 1));
  });
}

function drawMarketStall(s, layer) {
  layer((l) => {
    // Posts.
    l.fillRect(2, 8, 2, 15, TOWN.timber);
    l.fillRect(24, 8, 2, 15, TOWN.timber);
  });
  layer((l) => {
    // Goods: apples, bread loaves, cabbages, a crate.
    for (const [x, y] of [
      [5, 13],
      [7, 13],
      [6, 12],
    ])
      l.fillRect(x, y, 2, 2, TOWN.apple);
    l.setPx(6, 12, TOWN.tileHi);
    l.fillRect(11, 13, 4, 2, TOWN.bread);
    l.fillRect(12, 12, 3, 1, TOWN.timberHi);
    l.fillRect(17, 12, 3, 3, TOWN.leaf);
    l.setPx(17, 12, TOWN.leafHi);
    l.fillRect(20, 13, 3, 2, TOWN.leafSh);
  });
  layer((l) => {
    // Counter: plank front with a darker kick board.
    l.fillRect(1, 15, 26, 8, TOWN.timber);
    l.fillRect(1, 15, 26, 1, TOWN.timberHi);
    for (const y of [18, 21]) l.fillRect(1, y, 26, 1, TOWN.timberSh);
    for (const x of [7, 14, 21]) l.fillRect(x, 16, 1, 7, TOWN.timberSh);
  });
  layer((l) => {
    // Striped awning with a scalloped edge.
    fillTrapezoid(l, 2, 7, 3, 24, 1, 26, (x) => (Math.floor((x - 1) / 3) % 2 === 0 ? TOWN.stripe : TOWN.canvas));
    for (let x = 1; x <= 26; x++) {
      if (x % 3 !== 0) l.setPx(x, 8, Math.floor((x - 1) / 3) % 2 === 0 ? TOWN.stripeSh : TOWN.canvasSh);
    }
  });
}

function drawLibrary(s, layer) {
  layer((l) => {
    stoneWall(l, 2, 12, 28, 18);
    // Arched double door with gold handles, steps.
    l.fillRect(13, 21, 6, 9, TOWN.timberSh);
    l.fillRect(14, 20, 4, 1, TOWN.timberSh);
    l.fillRect(16, 21, 1, 9, TOWN.timberDk);
    l.setPx(15, 25, TOWN.gold);
    l.setPx(17, 25, TOWN.gold);
    // Tall arched lit windows.
    litWindow(l, 5, 16, 4, 8, true);
    litWindow(l, 23, 16, 4, 8, true);
    // Open-book emblem over the door.
    l.fillRect(13, 14, 6, 4, TOWN.slateSh);
    l.fillRect(14, 15, 2, 2, TOWN.page);
    l.fillRect(17, 15, 1, 2, TOWN.page);
    l.setPx(16, 15, TOWN.page);
  });
  layer((l) => {
    l.fillRect(10, 30, 12, 2, TOWN.stoneSh);
    l.fillRect(10, 30, 12, 1, TOWN.stoneHi);
  });
  // Slate-blue roof with a dark ridge.
  layer((l) => {
    fillTrapezoid(l, 4, 11, 7, 24, 1, 30, roofColor(SLATE_ROOF, 4));
  });
}

function drawMageTower(s, layer) {
  layer((l) => {
    // Round stone shaft (lit left, shaded right), glowing violet windows, small door.
    stoneWall(l, 3, 12, 14, 19);
    l.fillRect(3, 12, 2, 19, TOWN.stoneHi);
    l.fillRect(15, 12, 2, 19, TOWN.stoneSh);
    l.fillRect(8, 13, 4, 3, TOWN.magic);
    l.fillRect(9, 13, 2, 1, TOWN.magicHi);
    l.fillRect(8, 21, 4, 4, TOWN.magic);
    l.fillRect(9, 21, 1, 2, TOWN.magicHi);
    l.fillRect(8, 27, 4, 4, TOWN.timberSh);
    l.fillRect(8, 27, 4, 1, TOWN.timberDk);
  });
  // Balcony ledge (a perch on each side).
  layer((l) => {
    l.fillRect(1, 17, 18, 2, TOWN.stone);
    l.fillRect(1, 17, 18, 1, TOWN.stoneHi);
  });
  // Conical slate roof + gold finial.
  layer((l) => {
    fillTrapezoid(l, 3, 11, 10, 10, 2, 17, (x, y, a, b) =>
      x <= a + 1 ? TOWN.slateHi : x >= b - 1 ? TOWN.slateSh : y % 3 === 0 ? TOWN.slateSh : TOWN.slate,
    );
    l.fillRect(9, 10, 2, 1, TOWN.slateHi);
  });
  layer((l) => {
    l.setPx(10, 1, TOWN.gold);
    l.setPx(10, 2, TOWN.goldDk);
  });
}

function drawTreeRound(s, layer) {
  layer((l) => {
    l.fillRect(9, 16, 4, 9, TOWN.timber);
    l.fillRect(9, 16, 1, 9, TOWN.timberHi);
    l.fillRect(12, 16, 1, 9, TOWN.timberSh);
    l.fillRect(8, 24, 6, 1, TOWN.timberSh);
  });
  layer((l) => {
    const blobs = [
      [11, 9, 8, 7],
      [6, 12, 5, 4],
      [16, 12, 5, 4],
      [11, 5, 5, 4],
    ];
    for (const [cx, cy, rx, ry] of blobs) l.fillEllipse(cx, cy, rx, ry, TOWN.leaf);
    l.fillEllipse(12, 14, 6, 3, TOWN.leafSh);
    l.fillEllipse(8, 6, 3, 2, TOWN.leafHi);
    l.fillEllipse(5, 11, 2, 1, TOWN.leafHi);
    for (const [x, y] of [
      [14, 7],
      [17, 10],
      [9, 13],
      [13, 11],
    ])
      l.setPx(x, y, TOWN.leafSh);
  });
}

function drawTreeTall(s, layer) {
  layer((l) => {
    l.fillRect(6, 25, 2, 6, TOWN.timber);
    l.setPx(6, 25, TOWN.timberHi);
  });
  layer((l) => {
    l.fillEllipse(7, 14, 5, 12, TOWN.leaf);
    l.fillEllipse(8, 18, 4, 7, TOWN.leafSh);
    l.fillEllipse(5, 9, 2, 5, TOWN.leafHi);
    for (let y = 5; y < 26; y += 4) l.setPx(7 + ((y / 4) % 2 === 0 ? 1 : -1), y, TOWN.leafDk);
  });
}

function drawBarrel(s, layer) {
  layer((l) => {
    l.fillRect(1, 2, 8, 9, TOWN.timber);
    l.fillRect(2, 1, 6, 1, TOWN.timberHi);
    l.fillRect(1, 2, 8, 1, TOWN.timberSh);
    l.fillRect(1, 3, 1, 8, TOWN.timberHi);
    l.fillRect(8, 3, 1, 8, TOWN.timberSh);
    for (const x of [3, 6]) l.fillRect(x, 3, 1, 8, TOWN.timberSh);
    l.fillRect(1, 4, 8, 1, TOWN.iron);
    l.fillRect(1, 9, 8, 1, TOWN.iron);
  });
}

function drawFence(s) {
  // 22×10, tileable horizontally (posts at 0-1 and 11-12, rails run edge to edge). No outline (tiles).
  for (const x of [0, 11]) {
    s.fillRect(x, 0, 2, 10, TOWN.timberSh);
    s.setPx(x, 0, TOWN.timber);
    s.fillRect(x, 1, 1, 9, TOWN.timber);
  }
  for (const y of [2, 6]) {
    for (let x = 0; x < 22; x++) {
      if (x === 0 || x === 1 || x === 11 || x === 12) continue;
      s.setPx(x, y, TOWN.timberHi);
      s.setPx(x, y + 1, TOWN.timberSh);
    }
  }
}

function drawLamppost(s, layer) {
  layer((l) => {
    l.fillRect(3, 8, 2, 17, TOWN.iron);
    l.fillRect(3, 8, 1, 17, TOWN.ironHi);
    l.fillRect(2, 25, 4, 2, TOWN.iron);
    l.fillRect(2, 6, 4, 2, TOWN.iron);
  });
  layer((l) => {
    l.fillRect(2, 2, 4, 4, TOWN.lit);
    l.fillRect(3, 3, 2, 2, TOWN.fireCore);
    l.fillRect(1, 1, 6, 1, TOWN.iron);
    l.setPx(3, 0, TOWN.iron);
    l.setPx(4, 0, TOWN.iron);
  });
}

function drawBench(s, layer) {
  layer((l) => {
    // Backrest (rows 1-2), 3-row gap so the seat is a clean perch, seat (6-7), legs.
    l.fillRect(1, 1, 16, 2, TOWN.timber);
    l.fillRect(1, 1, 16, 1, TOWN.timberHi);
    l.fillRect(2, 3, 1, 3, TOWN.timberSh);
    l.fillRect(15, 3, 1, 3, TOWN.timberSh);
    l.fillRect(1, 6, 16, 2, TOWN.timber);
    l.fillRect(1, 6, 16, 1, TOWN.timberHi);
    l.fillRect(2, 8, 2, 2, TOWN.timberSh);
    l.fillRect(14, 8, 2, 2, TOWN.timberSh);
  });
}

/**
 * Prop specs in atlas order. `perches` give an x and a `fromY` to scan down from:
 * the perch y is the first opaque row at that x (the surface a character stands on).
 */
const TOWN_PROP_SPECS = [
  { key: 'library', w: 32, h: 32, draw: drawLibrary, perches: [{ x: 10 }, { x: 21 }] },
  { key: 'cottage', w: 32, h: 30, draw: drawCottage, perches: [{ x: 9 }, { x: 16 }] },
  { key: 'mage_tower', w: 20, h: 32, draw: drawMageTower, perches: [{ x: 1, fromY: 13 }, { x: 18, fromY: 13 }] },
  { key: 'tree_tall', w: 14, h: 32, draw: drawTreeTall },
  { key: 'lamppost', w: 8, h: 28, draw: drawLamppost },
  { key: 'market_stall', w: 28, h: 24, draw: drawMarketStall, perches: [{ x: 8 }, { x: 19 }] },
  { key: 'tree_round', w: 22, h: 26, draw: drawTreeRound, perches: [{ x: 11 }] },
  { key: 'tent', w: 24, h: 20, draw: drawTent },
  { key: 'well', w: 18, h: 20, draw: drawWell, perches: [{ x: 5, fromY: 7 }, { x: 12, fromY: 7 }] },
  { key: 'campfire', w: 12, h: 12, frames: 4, fps: 8, draw: drawCampfireFrame },
  { key: 'barrel', w: 10, h: 12, draw: drawBarrel, perches: [{ x: 5 }] },
  { key: 'bench', w: 18, h: 11, draw: drawBench, perches: [{ x: 6, fromY: 4 }, { x: 11, fromY: 4 }] },
  { key: 'fence', w: 22, h: 10, draw: drawFence, tileable: true, outline: false, perches: [{ x: 6 }, { x: 17 }] },
  { key: 'ground', w: 32, h: 8, draw: drawGroundTile, tileable: true, outline: false },
];

function buildTownProps() {
  const W = 192;
  const GAP = 1;
  // Shelf-pack in spec order (already tallest-first per row).
  const placed = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const spec of TOWN_PROP_SPECS) {
    const fullW = spec.w * (spec.frames ?? 1);
    if (x + fullW > W) {
      x = 0;
      y += rowH + GAP;
      rowH = 0;
    }
    placed.push({ spec, x, y });
    x += fullW + GAP;
    rowH = Math.max(rowH, spec.h);
  }
  const H = y + rowH;
  const sheet = createSurface(W, H);
  const props = {};

  for (const { spec, x: px, y: py } of placed) {
    const frames = spec.frames ?? 1;
    let first = null;
    for (let f = 0; f < frames; f++) {
      let surf;
      if (spec.outline === false) {
        surf = createSurface(spec.w, spec.h);
        spec.draw(surf, null, f);
      } else {
        const { frame, layer } = createLayeredFrame(spec.w, spec.h, TOWN.out);
        spec.draw(frame, layer, f);
        surf = frame;
      }
      if (f === 0) first = surf;
      blitSurface(sheet, surf, px + f * spec.w, py);
    }
    const entry = { x: px, y: py, w: spec.w, h: spec.h };
    if (spec.perches) {
      entry.perches = spec.perches.map(({ x: perchX, fromY = 0 }) => {
        for (let yy = fromY; yy < spec.h; yy++) {
          if (first.data[(yy * spec.w + perchX) * 4 + 3] > 0) return { x: perchX, y: yy };
        }
        throw new Error(`town prop ${spec.key}: no surface under perch x=${perchX}`);
      });
    }
    if (frames > 1) {
      entry.frames = frames;
      entry.fps = spec.fps;
    }
    if (spec.tileable) entry.tileable = true;
    props[spec.key] = entry;
  }

  const descriptor = {
    meta: {
      app: 'hermes-os-atlas-v1',
      version: '1.0.0',
      image: 'town-props.png',
      format: 'RGBA8888',
      size: { w: W, h: H },
      scale: 2,
    },
    props,
  };
  return { png: encodeRgbaPng(W, H, sheet.data), descriptor };
}

// ============================================================================
// 7. PLACEHOLDER MONSTERS (128x96 each: 4 cols x 3 rows of 32x32, facing LEFT)
// ============================================================================
// Row 0 idle (4 frames), row 1 hurt (2 frames), row 2 death (4 frames, last one
// almost gone). Original designs: a sprouting jelly, a winged imp, a mossy
// stone golem and a crowned brute (boss).
const MON = {
  out: CHIBI.out,
  shadow: hexToRgba('#000000', 70),
  eye: CHIBI.out,
  white: hexToRgba('#FFFFFF'),
  puff: hexToRgba('#E8E6F0', 200),
  puffSh: hexToRgba('#B8B4C8', 200),
  slimeHi: hexToRgba('#B4F7E0'),
  slime: hexToRgba('#5ED3AE'),
  slimeSh: hexToRgba('#3AA88A'),
  slimeDk: hexToRgba('#2A7A66'),
  sprout: hexToRgba('#7CC266'),
  sproutSh: hexToRgba('#4E9A47'),
  impHi: hexToRgba('#C29BF5'),
  imp: hexToRgba('#8E5BD6'),
  impSh: hexToRgba('#6A3FB0'),
  wing: hexToRgba('#4B2A7A'),
  wingHi: hexToRgba('#6E48A6'),
  horn: hexToRgba('#F0E2C0'),
  hornSh: hexToRgba('#C8B48E'),
  glowEye: hexToRgba('#FFD34A'),
  belly: hexToRgba('#DCC4FF'),
  rockHi: hexToRgba('#C7C0B2'),
  rock: hexToRgba('#9C9488'),
  rockSh: hexToRgba('#766F65'),
  rockDk: hexToRgba('#514B45'),
  moss: hexToRgba('#6DAA4E'),
  mossSh: hexToRgba('#4E8A3A'),
  ember: hexToRgba('#FFB43C'),
  emberCore: hexToRgba('#FFF0A0'),
  skinHi: hexToRgba('#D4775A'),
  skin: hexToRgba('#B0553E'),
  skinSh: hexToRgba('#83392C'),
  leather: hexToRgba('#4A3426'),
  leatherHi: hexToRgba('#6B4C36'),
  bone: hexToRgba('#F2E8CF'),
  gold: CHIBI.gold,
  goldDk: CHIBI.goldDk,
  gem: CHIBI.red,
  wood: hexToRgba('#8A5A33'),
  woodSh: hexToRgba('#5E3B20'),
  iron: hexToRgba('#7C8090'),
};

function fillTriangle(s, ax, ay, bx, by, cx, cy, color) {
  const minX = Math.floor(Math.min(ax, bx, cx));
  const maxX = Math.ceil(Math.max(ax, bx, cx));
  const minY = Math.floor(Math.min(ay, by, cy));
  const maxY = Math.ceil(Math.max(ay, by, cy));
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (area === 0) return;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const w0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
      const w1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 >= -0.01 && w1 >= -0.01 && w2 >= -0.01) s.setPx(x, y, color);
    }
  }
}

function groundShadow(layer, cx, rx) {
  layer((l) => l.fillEllipse(cx, 30, rx, 1, MON.shadow), { outline: false });
}

function smokePuffs(layer, puffs) {
  layer(
    (l) => {
      for (const [x, y, r] of puffs) {
        l.fillEllipse(x, y, r, r, MON.puffSh);
        l.fillEllipse(x - 1, y - 1, Math.max(1, r - 1), Math.max(1, r - 1), MON.puff);
      }
    },
    { outline: false },
  );
}

/** Two-pixel "x" eye for knocked-out faces. */
function xEye(l, x, y) {
  l.setPx(x, y, MON.eye);
  l.setPx(x + 2, y, MON.eye);
  l.setPx(x + 1, y + 1, MON.eye);
  l.setPx(x, y + 2, MON.eye);
  l.setPx(x + 2, y + 2, MON.eye);
}

/** Squeezed ">" / "<" eyes for the hurt row (facing left: ">" first). */
function squeezedEyes(l, x1, x2, y) {
  l.setPx(x1, y, MON.eye);
  l.setPx(x1 + 1, y + 1, MON.eye);
  l.setPx(x1, y + 2, MON.eye);
  l.setPx(x2 + 1, y, MON.eye);
  l.setPx(x2, y + 1, MON.eye);
  l.setPx(x2 + 1, y + 2, MON.eye);
}

// --- Slime: wide mint jelly dome with a leaf sprout -------------------------
function drawSlime(state, f) {
  const { frame, layer } = createLayeredFrame(32, 32, MON.out);
  const IDLE = [
    [20, 13],
    [22, 12],
    [20, 13],
    [18, 14],
  ];
  const HURT = [
    [23, 11],
    [21, 12],
  ];
  const DEATH = [
    [22, 11],
    [25, 7],
    [27, 4],
    [26, 2],
  ];
  const [w, h] = state === 'idle' ? IDLE[f] : state === 'hurt' ? HURT[f] : DEATH[f];
  const cx = 16;
  const bottom = 30;
  const top = bottom - h;
  groundShadow(layer, cx, Math.round(w / 2) + 1);
  // Sprout (behind the body), knocked over once it starts melting.
  layer((l) => {
    if (state === 'death' && f >= 1) {
      l.fillRect(cx + 3, top - 1, 3, 1, MON.sproutSh);
      l.fillRect(cx + 6, top - 2, 2, 1, MON.sprout);
      return;
    }
    l.fillRect(cx + 1, top - 3, 1, 3, MON.sproutSh);
    l.fillRect(cx - 2, top - 4, 3, 1, MON.sprout);
    l.setPx(cx - 1, top - 5, MON.sprout);
    l.fillRect(cx + 2, top - 5, 2, 1, MON.sprout);
    l.setPx(cx + 3, top - 6, MON.sprout);
  });
  layer((l) => {
    const rx = w / 2;
    for (let y = top; y <= bottom; y++) {
      const dy = (bottom - y) / h;
      const half = Math.round(rx * Math.sqrt(Math.max(0, 1 - dy * dy * dy)));
      for (let x = cx - half; x <= cx + half; x++) {
        let c = MON.slime;
        if (y >= bottom - 1 || x >= cx + half - 1) c = MON.slimeSh;
        if (y === bottom && (x === cx - half || x === cx + half)) c = MON.slimeDk;
        l.setPx(x, y, c);
      }
    }
    if (h >= 6) {
      l.fillRect(cx - Math.round(rx * 0.55), top + 2, 3, 1, MON.slimeHi);
      l.setPx(cx - Math.round(rx * 0.55) - 1, top + 3, MON.slimeHi);
      l.setPx(cx + Math.round(rx * 0.4), bottom - 3, MON.slimeHi);
    }
    // Face, looking left.
    const ey = top + Math.max(1, Math.round(h * 0.4));
    if (state === 'idle') {
      const blink = f === 3;
      for (const ex of [cx - 7, cx - 2]) {
        if (blink) l.fillRect(ex, ey + 2, 2, 1, MON.eye);
        else {
          l.fillRect(ex, ey, 2, 3, MON.eye);
          l.setPx(ex, ey, MON.white);
        }
      }
      l.setPx(cx - 5, ey + 4, MON.slimeDk);
      l.setPx(cx - 4, ey + 4, MON.slimeDk);
    } else if (state === 'hurt') {
      squeezedEyes(l, cx - 7, cx - 2, ey);
      l.fillRect(cx - 5, ey + 3, 2, 2, MON.slimeDk);
    } else if (h >= 4) {
      xEye(l, cx - 8, Math.min(ey, bottom - 3));
      xEye(l, cx - 3, Math.min(ey, bottom - 3));
    }
  });
  return frame;
}

// --- Imp: round violet flyer with bat wings, horns and an arrow tail -------
function drawImp(state, f) {
  const { frame, layer } = createLayeredFrame(32, 32, MON.out);
  const IDLE_BOB = [0, -1, -2, -1];
  const IDLE_WING = ['up', 'mid', 'down', 'mid'];
  let bob = 0;
  let wing = 'mid';
  if (state === 'idle') {
    bob = IDLE_BOB[f];
    wing = IDLE_WING[f];
  } else if (state === 'hurt') {
    wing = f === 0 ? 'up' : 'mid';
  } else {
    bob = [1, 6, 10, 12][f];
    wing = 'down';
  }
  const cx = 16;
  const cy = 14 + bob;
  if (state === 'death' && f === 3) {
    smokePuffs(layer, [
      [14, 26, 3],
      [19, 27, 2],
    ]);
    return frame;
  }
  groundShadow(layer, cx, Math.max(3, 6 - Math.max(0, -bob) - (state === 'death' ? 0 : 1)));
  const WING = {
    up: { tip: [10, -9], low: [6, 1] },
    mid: { tip: [11, -3], low: [6, 3] },
    down: { tip: [9, 4], low: [4, 5] },
  }[wing];
  const drawWing = (l, dir) => {
    const sx = cx + dir * 3;
    const sy = cy - 2;
    const tipX = sx + dir * WING.tip[0];
    const tipY = sy + WING.tip[1];
    fillTriangle(l, sx, sy, tipX, tipY, sx + dir * WING.low[0], sy + WING.low[1], MON.wing);
    fillTriangle(l, sx, sy, tipX, tipY, sx + dir * Math.round(WING.tip[0] * 0.6), sy + Math.round(WING.tip[1] * 0.6) + 1, MON.wingHi);
  };
  // Back wing + tail.
  layer((l) => {
    drawWing(l, 1);
    drawLine(l, cx + 4, cy + 4, cx + 8, cy + 6, MON.impSh);
    drawLine(l, cx + 8, cy + 6, cx + 10, cy + 3, MON.impSh);
    fillTriangle(l, cx + 9, cy + 1, cx + 12, cy + 2, cx + 10, cy + 4, MON.impSh);
  });
  // Body + feet + horns.
  layer((l) => {
    l.fillRect(cx - 3, cy + 6, 2, 2, MON.impSh);
    l.fillRect(cx + 1, cy + 6, 2, 2, MON.impSh);
  });
  layer((l) => {
    l.fillEllipse(cx, cy, 6, 6, MON.imp);
    l.fillEllipse(cx + 2, cy + 2, 4, 4, MON.impSh);
    l.fillEllipse(cx - 1, cy, 5, 5, MON.imp);
    l.fillEllipse(cx - 2, cy + 3, 3, 2, MON.belly);
    l.fillRect(cx - 4, cy - 4, 3, 1, MON.impHi);
    l.setPx(cx - 5, cy - 3, MON.impHi);
    // Face, looking left.
    if (state === 'idle') {
      l.fillRect(cx - 5, cy - 2, 2, 2, MON.glowEye);
      l.fillRect(cx - 1, cy - 2, 2, 2, MON.glowEye);
      l.setPx(cx - 5, cy - 1, MON.eye);
      l.setPx(cx - 1, cy - 1, MON.eye);
      l.fillRect(cx - 4, cy + 2, 3, 1, MON.eye);
      l.setPx(cx - 3, cy + 3, MON.white);
    } else if (state === 'hurt') {
      squeezedEyes(l, cx - 6, cx - 2, cy - 3);
      l.fillRect(cx - 4, cy + 2, 2, 2, MON.eye);
    } else {
      xEye(l, cx - 6, cy - 3);
      xEye(l, cx - 2, cy - 3);
    }
  });
  layer((l) => {
    fillTriangle(l, cx - 4, cy - 5, cx - 1, cy - 5, cx - 5, cy - 9, MON.horn);
    fillTriangle(l, cx + 1, cy - 5, cx + 4, cy - 5, cx + 4, cy - 9, MON.hornSh);
  });
  // Front wing.
  layer((l) => drawWing(l, -1));
  if (state === 'death' && f === 2) {
    smokePuffs(layer, [
      [10, 24, 2],
      [22, 22, 2],
    ]);
  }
  return frame;
}

// --- Golem: mossy stone hulk with one ember eye -----------------------------
function drawGolemBody(layer, b, eyeOn, face) {
  // Back arm.
  layer((l) => {
    l.fillRect(23, 13 + b, 5, 9, MON.rockSh);
    l.fillRect(23, 21 + b, 6, 5, MON.rockDk);
  });
  // Legs.
  layer((l) => {
    l.fillRect(11, 25, 5, 5, MON.rockSh);
    l.fillRect(19, 25, 5, 5, MON.rockDk);
    l.fillRect(11, 25, 5, 1, MON.rock);
  });
  // Torso.
  layer((l) => {
    l.fillRect(9, 11 + b, 16, 15 - b, MON.rock);
    l.fillRect(9, 11 + b, 16, 2, MON.rockHi);
    l.fillRect(21, 13 + b, 4, 13 - b, MON.rockSh);
    l.fillRect(9, 24, 16, 2, MON.rockSh);
    drawLine(l, 15, 15 + b, 17, 19 + b, MON.rockDk);
    drawLine(l, 17, 19 + b, 16, 22, MON.rockDk);
    l.fillRect(9, 10 + b, 6, 2, MON.moss);
    l.fillRect(18, 10 + b, 5, 1, MON.moss);
    l.setPx(10, 12 + b, MON.mossSh);
    l.setPx(19, 11 + b, MON.mossSh);
  });
  // Head (forward/left), heavy brow, ember eye.
  layer((l) => {
    l.fillRect(6, 5 + b, 10, 8, MON.rock);
    l.fillRect(6, 5 + b, 10, 1, MON.rockHi);
    l.fillRect(6, 7 + b, 10, 1, MON.rockDk);
    l.fillRect(13, 6 + b, 3, 7, MON.rockSh);
    l.fillRect(7, 4 + b, 5, 1, MON.moss);
    if (face === 'x') {
      xEye(l, 7, 8 + b);
    } else if (face === 'hurt') {
      l.fillRect(7, 9 + b, 3, 1, MON.eye);
    } else {
      l.fillRect(7, 8 + b, 3, 2, MON.ember);
      if (eyeOn) l.setPx(8, 8 + b, MON.emberCore);
    }
    l.fillRect(7, 11 + b, 4, 1, MON.rockDk);
  });
  // Front arm with a big fist.
  layer((l) => {
    l.fillRect(4, 13 + b, 5, 8, MON.rock);
    l.fillRect(4, 13 + b, 1, 8, MON.rockHi);
    l.fillRect(2, 20 + b, 7, 6, MON.rock);
    l.fillRect(2, 20 + b, 7, 1, MON.rockHi);
    l.fillRect(7, 21 + b, 2, 5, MON.rockSh);
    l.setPx(4, 23 + b, MON.rockDk);
    l.setPx(6, 23 + b, MON.rockDk);
  });
}

function drawGolem(state, f) {
  const { frame, layer } = createLayeredFrame(32, 32, MON.out);
  if (state === 'idle') {
    groundShadow(layer, 16, 12);
    drawGolemBody(layer, [0, 0, 1, 1][f], f % 2 === 0, 'eye');
  } else if (state === 'hurt') {
    groundShadow(layer, 16, 12);
    drawGolemBody(layer, 1, false, 'hurt');
    layer((l) => {
      l.fillRect(3, 9, 2, 2, MON.rockSh);
      l.setPx(1, 14, MON.rock);
    });
  } else if (f === 0) {
    groundShadow(layer, 16, 12);
    drawGolemBody(layer, 2, false, 'x');
  } else {
    // Crumbling into a rubble pile.
    const PILES = {
      1: [
        [5, 21, 6, 5],
        [11, 18, 11, 8],
        [20, 20, 7, 6],
        [8, 13, 7, 6],
      ],
      2: [
        [4, 25, 6, 5],
        [10, 23, 12, 7],
        [21, 25, 6, 5],
        [14, 20, 5, 3],
      ],
      3: [
        [8, 27, 6, 3],
        [15, 26, 8, 4],
      ],
    }[f];
    groundShadow(layer, 16, 12);
    layer((l) => {
      for (const [x, y, w, h] of PILES) {
        l.fillRect(x, y, w, h, MON.rock);
        l.fillRect(x, y, w, 1, MON.rockHi);
        l.fillRect(x + w - 2, y + 1, 2, h - 1, MON.rockSh);
      }
      if (f === 1) l.fillRect(8, 12, 4, 1, MON.moss);
    });
    if (f < 3) {
      smokePuffs(layer, [
        [6, 20 + f * 3, 2],
        [26, 19 + f * 3, 2],
      ]);
    }
  }
  return frame;
}

// --- Crowned Brute (boss): hulking brute, tiny gold crown, studded club -----
function drawBruteBody(layer, opts) {
  const { b = 0, face = 'angry', crown = [0, 0], clubDown = false, glint = false } = opts;
  // Back arm.
  layer((l) => {
    l.fillRect(25, 14 + b, 4, 9, MON.skinSh);
    l.fillEllipse(27, 23 + b, 2, 2, MON.skinSh);
  });
  // Legs.
  layer((l) => {
    l.fillRect(13, 25, 5, 5, MON.skinSh);
    l.fillRect(20, 25, 5, 5, MON.skinSh);
    l.fillRect(12, 29, 7, 1, MON.leather);
    l.fillRect(19, 29, 7, 1, MON.leather);
  });
  // Torso: big hunched chest and belly, leather loincloth with a gold buckle.
  layer((l) => {
    l.fillEllipse(19, 17 + b, 9, 8, MON.skin);
    l.fillEllipse(21, 19 + b, 7, 6, MON.skinSh);
    l.fillEllipse(17, 17 + b, 7, 6, MON.skin);
    l.fillEllipse(15, 19 + b, 3, 3, MON.skinHi);
    l.fillRect(14, 12 + b, 6, 1, MON.skinHi);
    l.fillRect(11, 23, 16, 3, MON.leather);
    l.fillRect(11, 23, 16, 1, MON.leatherHi);
    l.fillRect(15, 23, 3, 2, MON.gold);
    l.fillRect(13, 26, 5, 2, MON.leather);
  });
  // Head: small, forward (left), underbite with tusks, glowing eye.
  layer((l) => {
    l.fillEllipse(10, 11 + b, 5, 5, MON.skin);
    l.fillEllipse(12, 12 + b, 3, 4, MON.skinSh);
    l.fillRect(6, 14 + b, 7, 3, MON.skinSh);
    l.fillRect(6, 14 + b, 7, 1, MON.skin);
    l.setPx(7, 13 + b, MON.bone);
    l.setPx(7, 12 + b, MON.bone);
    l.setPx(11, 13 + b, MON.bone);
    if (face === 'x') {
      xEye(l, 6, 8 + b);
    } else if (face === 'hurt') {
      squeezedEyes(l, 6, 9, 8 + b);
    } else {
      l.fillRect(6, 9 + b, 2, 2, MON.glowEye);
      l.setPx(6, 10 + b, MON.eye);
      if (glint) l.setPx(7, 9 + b, MON.white);
      l.fillRect(5, 8 + b, 4, 1, MON.eye);
    }
  });
  // Tiny crown.
  layer((l) => {
    const [dx, dy] = crown;
    const x = 7 + dx;
    const y = 4 + b + dy;
    l.fillRect(x, y + 2, 6, 2, MON.gold);
    l.setPx(x, y + 1, MON.gold);
    l.setPx(x + 2, y, MON.gold);
    l.setPx(x + 2, y + 1, MON.gold);
    l.setPx(x + 5, y + 1, MON.gold);
    l.fillRect(x, y + 3, 6, 1, MON.goldDk);
    l.setPx(x + 3, y + 2, MON.gem);
  });
  // Club (studded) + front arm.
  layer((l) => {
    if (clubDown) {
      l.fillRect(1, 28, 9, 2, MON.wood);
      l.fillEllipse(3, 27, 3, 2, MON.woodSh);
      l.setPx(2, 25, MON.iron);
      l.setPx(5, 26, MON.iron);
      return;
    }
    drawLine(l, 6, 19 + b, 3, 26, MON.wood, MON.woodSh);
    l.fillEllipse(3, 27, 3, 3, MON.wood);
    l.fillEllipse(4, 28, 2, 2, MON.woodSh);
    for (const [x, y] of [
      [0, 27],
      [3, 24],
      [6, 27],
      [2, 29],
    ])
      l.setPx(x, y, MON.iron);
  });
  layer((l) => {
    drawLine(l, 14, 15 + b, 8, 19 + b, MON.skin, MON.skinSh);
    drawLine(l, 14, 16 + b, 8, 20 + b, MON.skin, MON.skinSh);
    l.fillEllipse(7, 20 + b, 2, 2, MON.skin);
    l.setPx(6, 19 + b, MON.skinHi);
  });
}

function drawCrownedBrute(state, f) {
  const { frame, layer } = createLayeredFrame(32, 32, MON.out);
  if (state === 'idle') {
    groundShadow(layer, 17, 13);
    drawBruteBody(layer, { b: [0, 0, 1, 1][f], glint: f % 2 === 1 });
  } else if (state === 'hurt') {
    groundShadow(layer, 17, 13);
    drawBruteBody(layer, { b: 1, face: 'hurt', crown: [1, -1] });
  } else if (f === 0) {
    groundShadow(layer, 17, 13);
    drawBruteBody(layer, { b: 2, face: 'x', crown: [2, -2] });
  } else {
    // Collapse: squash the body toward the ground; the crown pops off and lands.
    const body = createLayeredFrame(32, 32, MON.out);
    drawBruteBody(body.layer, { b: 2, face: 'x', crown: [40, 40], clubDown: true });
    const squash = [1, 0.55, 0.3, 0.2][f];
    const squashed = createSurface(32, 32);
    for (let y = 0; y < 32; y++) {
      const srcY = Math.round(31 - (31 - y) / squash);
      if (srcY < 0) continue;
      for (let x = 0; x < 32; x++) {
        const si = (srcY * 32 + x) * 4;
        if (body.frame.data[si + 3] === 0) continue;
        squashed.setPx(x, y, [body.frame.data[si], body.frame.data[si + 1], body.frame.data[si + 2], body.frame.data[si + 3]]);
      }
    }
    groundShadow(layer, 17, 13);
    layer((l) => compositeSurface(l, squashed), { outline: false });
    const CROWN = { 1: [20, 2], 2: [25, 22], 3: [24, 26] }[f];
    layer((l) => {
      const [x, y] = CROWN;
      l.fillRect(x, y + 2, 6, 2, MON.gold);
      l.setPx(x, y + 1, MON.gold);
      l.setPx(x + 2, y + 1, MON.gold);
      l.setPx(x + 5, y + 1, MON.gold);
      l.setPx(x + 3, y + 2, MON.gem);
    });
    if (f < 3) {
      smokePuffs(layer, [
        [5, 27, 2],
        [28, 27, 2],
      ]);
    }
  }
  return frame;
}

const GAME_MONSTERS = [
  { key: 'slime', draw: drawSlime },
  { key: 'imp', draw: drawImp },
  { key: 'golem', draw: drawGolem },
  { key: 'crowned_brute', draw: drawCrownedBrute },
];

function buildMonsterSheet(draw) {
  const FW = 32;
  const sheet = createSurface(FW * 4, FW * 3);
  for (let f = 0; f < 4; f++) blitSurface(sheet, draw('idle', f), f * FW, 0);
  for (let f = 0; f < 2; f++) {
    // Hit flash (white, then a red tint) with a small knock-back to the right.
    const base = draw('hurt', f);
    if (f === 0) flashSurface(base, [255, 255, 255], 0.7);
    else flashSurface(base, [255, 70, 70], 0.25);
    const shifted = createSurface(FW, FW);
    compositeSurface(shifted, base, f === 0 ? 2 : 1, 0);
    blitSurface(sheet, shifted, f * FW, FW);
  }
  const FADE = [1, 0.8, 0.5, 0.2];
  for (let f = 0; f < 4; f++) {
    const base = draw('death', f);
    fadeSurface(base, FADE[f]);
    blitSurface(sheet, base, f * FW, 2 * FW);
  }
  return encodeRgbaPng(FW * 4, FW * 3, sheet.data);
}

function buildGameMonsters() {
  return GAME_MONSTERS.map(({ key, draw }) => ({
    key,
    png: buildMonsterSheet(draw),
    descriptor: {
      meta: {
        app: 'hermes-os-sprite-v1',
        version: '1.0.0',
        image: `${key}.png`,
        format: 'RGBA8888',
        size: { w: 128, h: 96 },
        frameSize: { w: 32, h: 32 },
        scale: 2,
      },
      animations: {
        idle: { row: 0, frames: 4, fps: 6, loop: true },
        hurt: { row: 1, frames: 2, fps: 8, loop: false },
        death: { row: 2, frames: 4, fps: 8, loop: false },
      },
    },
  }));
}

function main() {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = resolve(rootDir, 'src/assets/sprites');
  mkdirSync(outDir, { recursive: true });
  // `--guild-only` regenerates just the guild art (and leaves every other sheet untouched).
  if (!process.argv.includes('--guild-only')) generateCoreAndGameArt(rootDir, outDir);

  // Guild art: isometric hall atlas, champion marks, knight + visitor placeholder sheets and portraits.
  const guildDir = resolve(outDir, 'guild');
  mkdirSync(resolve(guildDir, 'characters'), { recursive: true });
  const guild = writeGuildArt(guildDir, encodeRgbaPng, (file, data) => writeFileSync(file, data));
  console.log(
    `Generated guild art in ${guildDir}: iso-tiles ${guild.iso.w}x${guild.iso.h}, champion-marks ${guild.marks.w}x${guild.marks.h}, ${guild.characters.length} character sheets`,
  );
}

function generateCoreAndGameArt(rootDir, outDir) {
  const mini = buildFrierenMini();
  writeFileSync(resolve(outDir, 'frieren-mini.png'), mini.png);
  writeFileSync(resolve(outDir, 'frieren-mini.json'), `${JSON.stringify(mini.descriptor, null, 2)}\n`);

  const portrait = buildFrierenPortrait();
  writeFileSync(resolve(outDir, 'frieren-portrait.png'), portrait.png);
  writeFileSync(resolve(outDir, 'frieren-portrait.json'), `${JSON.stringify(portrait.descriptor, null, 2)}\n`);

  const knights = buildKnightsIsometric();
  writeFileSync(resolve(outDir, 'knights-isometric.png'), knights.png);
  writeFileSync(resolve(outDir, 'knights-isometric.json'), `${JSON.stringify(knights.descriptor, null, 2)}\n`);

  console.log(
    `Generated sprites in ${outDir}: frieren-mini (${mini.png.length}B), frieren-portrait (${portrait.png.length}B), knights-isometric (${knights.png.length}B)`,
  );

  // Game art (top-bar idle game): party lead, town props, placeholder monsters.
  const chibi = buildFrierenChibi();
  writeFileSync(resolve(outDir, 'frieren-chibi.png'), chibi.png);
  writeFileSync(resolve(outDir, 'frieren-chibi.json'), `${JSON.stringify(chibi.descriptor, null, 2)}\n`);
  const town = buildTownProps();
  writeFileSync(resolve(outDir, 'town-props.png'), town.png);
  writeFileSync(resolve(outDir, 'town-props.json'), `${JSON.stringify(town.descriptor, null, 2)}\n`);
  // Placeholder monsters go to BOTH the web offline fallback and the intelligence seed assets.
  const monsterDirs = [
    resolve(outDir, 'monsters'),
    resolve(rootDir, '../../backend/crates/intelligence/assets/game/monsters'),
  ];
  for (const dir of monsterDirs) mkdirSync(dir, { recursive: true });
  const monsters = buildGameMonsters();
  for (const monster of monsters) {
    for (const dir of monsterDirs) writeFileSync(resolve(dir, `${monster.key}.png`), monster.png);
    writeFileSync(
      resolve(monsterDirs[0], `${monster.key}.json`),
      `${JSON.stringify(monster.descriptor, null, 2)}\n`,
    );
  }

  console.log(
    `Generated game art: frieren-chibi (${chibi.png.length}B), town-props (${town.png.length}B), monsters [${monsters
      .map((m) => `${m.key} ${m.png.length}B`)
      .join(', ')}] -> ${monsterDirs.join(' + ')}`,
  );
}

main();
