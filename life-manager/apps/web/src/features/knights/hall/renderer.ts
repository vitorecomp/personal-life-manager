/**
 * Canvas-2D drawing of the hall. The scene is painted at 1× into an offscreen buffer (floor layer
 * cached), then blitted at an integer zoom with smoothing off, so every pixel stays square. Tags,
 * bubbles and emotes are drawn afterwards in screen space so their text stays sharp.
 */
import {
  CHAMPION_MARKS,
  CHARACTER_SHEET_LAYOUT,
  ISO_TILE_ATLAS,
  ISO_TILES_SHEET_URL,
  characterPoseFor,
  isoDrawPosition,
  isoToScreen,
  type IsoTileKey,
} from '@hermes/ui';
import {
  SHORT_WALL,
  buildDrawList,
  floorKeyAt,
  stackLabels,
  type Camera,
  type CharacterDepth,
  type HallItem,
  type HallLayout,
} from './hallModel';
import type { GuildSpriteStore } from './sprites';
import type { EmoteKind, WalkerPose } from './simulation';

export interface RenderCharacter {
  id: string;
  kind: 'knight' | 'visitor';
  u: number;
  v: number;
  alpha: number;
  pose: WalkerPose;
  sheetUrl: string;
  crest: string | null;
  /** Placeholder drawn when `sheetUrl` (a gallery look) fails to load or has the wrong size. */
  fallbackSheetUrl?: string;
  fallbackCrest?: string | null;
  champion: boolean;
  phase: number;
}

export interface SceneInput {
  layout: HallLayout;
  store: GuildSpriteStore;
  characters: readonly RenderCharacter[];
  now: number;
  /** Reduced motion: every animation holds its first frame. */
  frozen: boolean;
  /** Wall key → fade amount 0..1. */
  wallFade: ReadonlyMap<string, number>;
  bannerCrests: readonly string[];
  questScrolls: number;
  urgentScrolls: number;
  selectedId: string | null;
  hoveredId: string | null;
}

const SELECT_COLOR = '#F87C18';
const HOVER_COLOR = '#F6F6F4';

function frameOf(now: number, fps: number, frames: number, offset: number, frozen: boolean): number {
  if (frozen || frames <= 1 || fps <= 0) return 0;
  return Math.floor(((now + offset) / 1000) * fps) % frames;
}

/** Floor, slab edges and rugs: everything that never covers a character. */
export function drawFloorLayer(ctx: CanvasRenderingContext2D, layout: HallLayout, store: GuildSpriteStore): boolean {
  const sheet = store.image(ISO_TILES_SHEET_URL);
  if (!sheet) return false;
  const { originX: ox, originY: oy } = layout.bounds;
  ctx.clearRect(0, 0, layout.bounds.width, layout.bounds.height);
  const put = (key: IsoTileKey, gx: number, gy: number) => {
    const e = ISO_TILE_ATLAS[key];
    const p = isoDrawPosition(key, gx, gy);
    ctx.drawImage(sheet, e.x, e.y, e.w, e.h, ox + p.x, oy + p.y, e.w, e.h);
  };
  for (let gy = 0; gy < layout.h; gy++) for (let gx = 0; gx < layout.w; gx++) put(floorKeyAt(layout, gx, gy), gx, gy);
  for (let gy = 0; gy < layout.h; gy++) put('floor_edge_x', layout.w - 1, gy);
  for (let gx = 0; gx < layout.w; gx++) put('floor_edge_y', gx, layout.h - 1);
  for (const item of layout.items) {
    if (ISO_TILE_ATLAS[item.key].zOffset === -90) put(item.key, item.gx, item.gy);
  }
  return true;
}

/** A 1 px iso diamond outline (selection / hover ring) around a floor point. */
function drawDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, color: string): void {
  ctx.fillStyle = color;
  const hw = 12;
  for (let i = 0; i <= hw; i++) {
    const dy = Math.round((hw - i) / 2);
    ctx.fillRect(cx - i, cy - dy, 1, 1);
    ctx.fillRect(cx + i, cy - dy, 1, 1);
    ctx.fillRect(cx - i, cy + dy, 1, 1);
    ctx.fillRect(cx + i, cy + dy, 1, 1);
  }
}

function drawItem(ctx: CanvasRenderingContext2D, input: SceneInput, item: HallItem, sheet: HTMLImageElement): void {
  const { layout, store, now, frozen } = input;
  const { originX: ox, originY: oy } = layout.bounds;
  const fade = item.wallKey ? (input.wallFade.get(item.wallKey) ?? 0) : 0;
  const draw = (key: IsoTileKey, alpha: number) => {
    const e = ISO_TILE_ATLAS[key];
    const p = isoDrawPosition(key, item.gx, item.gy);
    const frame = frameOf(now, e.fps ?? 0, e.frames ?? 1, (item.frameOffset * 1000) / Math.max(1, e.fps ?? 1), frozen);
    ctx.globalAlpha = alpha;
    if (e.tint === 'crest') {
      const crest = input.bannerCrests[(item.crestIndex ?? 0) % Math.max(1, input.bannerCrests.length)] ?? '#d94a4a';
      const src = store.tintedRect(ISO_TILES_SHEET_URL, e, crest);
      if (src) ctx.drawImage(src, ox + p.x, oy + p.y);
      else ctx.drawImage(sheet, e.x, e.y, e.w, e.h, ox + p.x, oy + p.y, e.w, e.h);
    } else {
      ctx.drawImage(sheet, e.x + frame * e.w, e.y, e.w, e.h, ox + p.x, oy + p.y, e.w, e.h);
    }
    ctx.globalAlpha = 1;
  };
  // Faded walls cut away to their short version (and what hangs on them goes with the tall part).
  if (fade > 0 && item.isWall) {
    const short = SHORT_WALL[item.key];
    if (short) draw(short, 1);
    if (fade < 1) draw(item.key, 1 - fade);
    return;
  }
  if (fade >= 1) return;
  draw(item.key, 1 - fade);
  if (item.key === 'quest_board' && input.questScrolls > 0) {
    const board = ISO_TILE_ATLAS.quest_board;
    const p = isoDrawPosition('quest_board', item.gx, item.gy);
    (board.pins ?? []).slice(0, input.questScrolls).forEach((pin, i) => {
      const key: IsoTileKey = i < input.urgentScrolls ? 'quest_scroll_urgent' : 'quest_scroll';
      const d = ISO_TILE_ATLAS[key];
      ctx.drawImage(sheet, d.x, d.y, d.w, d.h, ox + p.x + pin.x - d.anchor.x, oy + p.y + pin.y - d.anchor.y, d.w, d.h);
    });
  }
}

function drawCharacter(ctx: CanvasRenderingContext2D, input: SceneInput, c: RenderCharacter): void {
  const { originX: ox, originY: oy } = input.layout.bounds;
  const broken = c.fallbackSheetUrl !== undefined && input.store.broken(c.sheetUrl, CHARACTER_SHEET_LAYOUT.sheetSize);
  const src = broken
    ? input.store.tintedSheet(c.fallbackSheetUrl!, c.fallbackCrest ?? null)
    : input.store.tintedSheet(c.sheetUrl, c.crest);
  if (!src) return;
  const p = isoToScreen(c.u, c.v);
  const pose = characterPoseFor(c.pose.pose, c.pose.facing);
  const anim = CHARACTER_SHEET_LAYOUT.animations[pose.animation];
  const frame = pose.holdFrame ?? frameOf(input.now, anim.fps, anim.frames, c.phase, input.frozen);
  const { w, h } = CHARACTER_SHEET_LAYOUT.frameSize;
  const anchor = CHARACTER_SHEET_LAYOUT.anchor;
  const dx = Math.round(ox + p.x - anchor.x);
  const dy = Math.round(oy + p.y - anchor.y);
  ctx.globalAlpha = c.alpha;
  if (pose.flipX) {
    ctx.save();
    ctx.translate(dx + w, dy);
    ctx.scale(-1, 1);
    ctx.drawImage(src, frame * w, anim.row * h, w, h, 0, 0, w, h);
    ctx.restore();
  } else {
    ctx.drawImage(src, frame * w, anim.row * h, w, h, dx, dy, w, h);
  }
  ctx.globalAlpha = 1;
}

/** Paints walls, furniture and characters (on top of the floor layer) into the 1× scene buffer. */
export function drawScene(ctx: CanvasRenderingContext2D, floor: CanvasImageSource | null, input: SceneInput): void {
  const { layout, store, now, frozen } = input;
  const { originX: ox, originY: oy, width, height } = layout.bounds;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, width, height);
  if (floor) ctx.drawImage(floor, 0, 0);
  const sheet = store.image(ISO_TILES_SHEET_URL);
  if (!sheet) return;
  const marks = store.image(CHAMPION_MARKS.sheetUrl);
  const byId = new Map(input.characters.map((c) => [c.id, c]));
  const depths: CharacterDepth[] = input.characters.map((c) => ({
    id: c.id,
    u: c.u,
    v: c.v,
    slotZ: c.pose.slotZ,
    champion: c.champion,
    shadow: !c.pose.lying && !c.pose.seated,
  }));
  for (const entry of buildDrawList(layout.items, depths)) {
    if (entry.kind === 'item') {
      drawItem(ctx, input, entry.item, sheet);
      continue;
    }
    const c = byId.get(entry.id);
    if (!c) continue;
    const p = isoToScreen(c.u, c.v);
    const fx = Math.round(ox + p.x);
    const fy = Math.round(oy + p.y);
    if (entry.kind === 'shadow') {
      const s = ISO_TILE_ATLAS.char_shadow;
      ctx.globalAlpha = c.alpha;
      ctx.drawImage(sheet, s.x, s.y, s.w, s.h, fx - s.anchor.x, fy - s.anchor.y, s.w, s.h);
      ctx.globalAlpha = 1;
      if (c.id === input.selectedId) drawDiamond(ctx, fx, fy, SELECT_COLOR);
      else if (c.id === input.hoveredId) drawDiamond(ctx, fx, fy, HOVER_COLOR);
    } else if (entry.kind === 'circle' && marks) {
      const m = CHAMPION_MARKS.circle;
      const f = frameOf(now, m.fps, m.frames, c.phase, frozen);
      ctx.drawImage(marks, m.x + f * m.w, m.y, m.w, m.h, fx - m.anchor.x, fy - m.anchor.y, m.w, m.h);
    } else if (entry.kind === 'character') {
      if ((c.pose.lying || c.pose.seated) && (c.id === input.selectedId || c.id === input.hoveredId)) {
        drawDiamond(ctx, fx, fy, c.id === input.selectedId ? SELECT_COLOR : HOVER_COLOR);
      }
      drawCharacter(ctx, input, c);
    } else if (entry.kind === 'sigil' && marks) {
      const m = CHAMPION_MARKS.sigil;
      const f = frameOf(now, m.fps, m.frames, c.phase, frozen);
      const lift = c.pose.lying ? -18 : CHAMPION_MARKS.sigilOffsetY;
      ctx.drawImage(marks, m.x + f * m.w, m.y, m.w, m.h, fx - m.anchor.x, fy + lift - m.anchor.y, m.w, m.h);
    }
  }
}

// ---------------------------------------------------------------------------
// Screen-space overlay
// ---------------------------------------------------------------------------

export interface CharacterLabel {
  tag?: string;
  tagColor?: string;
  bubble?: string;
  emote?: EmoteKind | null;
  champion?: boolean;
}

export interface OverlayInput {
  layout: HallLayout;
  camera: Camera;
  dpr: number;
  characters: readonly RenderCharacter[];
  labels: ReadonlyMap<string, CharacterLabel>;
  areaHint: { text: string; x: number; y: number } | null;
}

const EMOTE_STYLE: Record<EmoteKind, { glyph: string; bg: string; fg: string }> = {
  check: { glyph: '✓', bg: '#A8F040', fg: '#08080B' },
  alert: { glyph: '!', bg: '#F87C18', fg: '#08080B' },
  error: { glyph: '!', bg: '#EB4511', fg: '#F6F6F4' },
};

function box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, bg: string, border: string, lw: number) {
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = border;
  ctx.lineWidth = lw;
  ctx.strokeRect(x + lw / 2, y + lw / 2, w - lw, h - lw);
}

/** Head-top of a character in screen px. */
export function characterHeadScreen(layout: HallLayout, cam: Camera, c: Pick<RenderCharacter, 'u' | 'v' | 'pose' | 'champion'>) {
  const p = isoToScreen(c.u, c.v);
  const lift = c.pose.lying ? 22 : c.champion ? 56 : 44;
  return {
    x: cam.x + (layout.bounds.originX + p.x) * cam.zoom,
    y: cam.y + (layout.bounds.originY + p.y - lift) * cam.zoom,
  };
}

export function drawOverlay(ctx: CanvasRenderingContext2D, input: OverlayInput): void {
  const { dpr } = input;
  const font = Math.round(12 * dpr);
  const pad = Math.round(4 * dpr);
  const lw = Math.max(1, Math.round(dpr));
  const gap = Math.round(3 * dpr);
  const tail = Math.round(5 * dpr);
  ctx.font = `600 ${font}px 'JetBrains Mono', 'IBM Plex Mono', ui-monospace, monospace`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const lineH = font + pad * 2;
  const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

  // 1. Measure each label stack (tag + emote, bubble above) anchored over the head.
  interface Stack {
    c: RenderCharacter;
    head: { x: number; y: number };
    tag?: string;
    tagW: number;
    bubble?: string;
    bubbleW: number;
    emote: EmoteKind | null;
    color: string;
    height: number;
    width: number;
  }
  const stacks: Stack[] = [];
  for (const c of input.characters) {
    const label = input.labels.get(c.id);
    if (!label || (!label.tag && !label.bubble && !label.emote)) continue;
    const tag = label.tag ? clip(label.tag, 28) : undefined;
    const bubble = label.bubble ? clip(label.bubble, 32) : undefined;
    const tagW = tag ? Math.ceil(ctx.measureText(tag).width) + pad * 2 : 0;
    const bubbleW = bubble ? Math.ceil(ctx.measureText(bubble).width) + pad * 2 : 0;
    const emote = label.emote ?? null;
    const rowW = tag ? tagW + (emote ? gap + lineH : 0) : emote ? lineH : 0;
    const rows = (tag || emote ? lineH : 0) + (bubble ? lineH + tail + (tag || emote ? gap : 0) : 0);
    stacks.push({
      c,
      head: characterHeadScreen(input.layout, input.camera, c),
      tag,
      tagW,
      bubble,
      bubbleW,
      emote,
      color: label.tagColor ?? '#262830',
      height: rows,
      width: Math.max(rowW, bubbleW),
    });
  }
  // 2. Resolve overlaps (front characters keep their place).
  const bottoms = stackLabels(
    stacks.map((s) => ({
      id: s.c.id,
      x0: s.head.x - s.width / 2,
      x1: s.head.x + s.width / 2,
      bottom: s.head.y - gap,
      height: s.height,
      depth: s.c.u + s.c.v,
    })),
    gap,
  );
  // 3. Draw back to front; a label pushed away keeps a thin leader to its head.
  const emotes: Array<{ kind: EmoteKind; x: number; y: number; alpha: number }> = [];
  for (const s of [...stacks].sort((a, b) => a.c.u + a.c.v - (b.c.u + b.c.v))) {
    const hx = Math.round(s.head.x);
    let y = Math.round(bottoms.get(s.c.id) ?? s.head.y - gap);
    ctx.globalAlpha = s.c.alpha;
    if (y < s.head.y - gap - 1) {
      ctx.fillStyle = s.color;
      ctx.fillRect(hx, y, lw, Math.round(s.head.y - gap - y));
    }
    if (s.tag || s.emote) {
      const rowW = s.tag ? s.tagW + (s.emote ? gap + lineH : 0) : lineH;
      const x0 = Math.round(hx - rowW / 2);
      if (s.tag) {
        box(ctx, x0, y - lineH, s.tagW, lineH, 'rgba(8, 8, 11, 0.9)', s.color, lw);
        ctx.fillStyle = '#F6F6F4';
        ctx.fillText(s.tag, x0 + s.tagW / 2, y - lineH / 2);
      }
      if (s.emote) emotes.push({ kind: s.emote, x: s.tag ? x0 + s.tagW + gap : x0, y: y - lineH, alpha: s.c.alpha });
      y -= lineH + gap;
    }
    if (s.bubble) {
      const x = Math.round(hx - s.bubbleW / 2);
      const top = y - lineH - tail;
      box(ctx, x, top, s.bubbleW, lineH, '#F4F6C2', '#08080B', lw);
      // Pixel tail pointing down at the head.
      for (let i = 0; i < tail; i++) {
        const half = tail - i;
        ctx.fillStyle = '#08080B';
        ctx.fillRect(hx - half, top + lineH - lw + i, half * 2, 1);
        if (half - lw > 0) {
          ctx.fillStyle = '#F4F6C2';
          ctx.fillRect(hx - half + lw, top + lineH - lw + i, (half - lw) * 2, 1);
        }
      }
      ctx.fillStyle = '#08080B';
      ctx.fillText(s.bubble, hx, top + lineH / 2);
    }
    ctx.globalAlpha = 1;
  }
  // Emotes last: a ✓ or ! must never hide under someone else's tag.
  for (const e of emotes) {
    const st = EMOTE_STYLE[e.kind];
    ctx.globalAlpha = e.alpha;
    box(ctx, e.x, e.y, lineH, lineH, st.bg, '#08080B', lw);
    ctx.fillStyle = st.fg;
    ctx.fillText(st.glyph, e.x + lineH / 2, e.y + lineH / 2);
  }
  ctx.globalAlpha = 1;
  if (input.areaHint) {
    const { text } = input.areaHint;
    const w = Math.ceil(ctx.measureText(text).width) + pad * 2;
    const x = Math.round(input.areaHint.x + 14 * dpr);
    const y = Math.round(input.areaHint.y + 14 * dpr);
    box(ctx, x, y, w, lineH, 'rgba(8, 8, 11, 0.9)', '#F87C18', lw);
    ctx.fillStyle = '#F87C18';
    ctx.fillText(text, x + w / 2, y + lineH / 2);
  }
}

