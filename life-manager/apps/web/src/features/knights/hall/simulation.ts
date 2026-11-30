/**
 * Characters walking around the hall: each walker follows a BFS path tile by tile (4 facings), then
 * glides onto its seat. Emotes (✓ / !) and the victory pose are timed here too. Plain mutable objects
 * so the canvas loop can step them every frame without React; no DOM.
 */
import { isoFacingForStep, type IsoFacing, type IsoSlotPose } from '@hermes/ui';
import { doorSlot, findPath, type HallLayout, type HallSlot, type Tile } from './hallModel';

export const WALK_SPEED = 2.4; // tiles per second
export const VICTORY_MS = 1600;
export const EMOTE_MS = 2600;
export const FADE_MS = 400;

export type EmoteKind = 'check' | 'alert' | 'error';

export interface Walker {
  id: string;
  kind: 'knight' | 'visitor';
  u: number;
  v: number;
  path: Tile[];
  /** Final point after the path (the seat). */
  glide: { u: number; v: number } | null;
  target: HallSlot;
  facing: IsoFacing;
  moving: boolean;
  /** 0..1, fades in at the door and out when leaving. */
  alpha: number;
  leaving: boolean;
  /** Removed by the caller once `gone` (left through the door). */
  gone: boolean;
  /** Stays put (e.g. victory pose) until this time, then follows `pendingTarget`. */
  holdUntil: number;
  pendingTarget: HallSlot | null;
  victoryUntil: number;
  emote: { kind: EmoteKind; until: number } | null;
  /** Animation phase offset (ms) so the cast doesn't move in lockstep. */
  phase: number;
}

function hashPhase(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h) % 1000;
}

/** A walker already at its slot (first load), or entering through the door. */
export function createWalker(
  id: string,
  kind: 'knight' | 'visitor',
  slot: HallSlot,
  layout: HallLayout,
  options: { enterAtDoor?: boolean; now?: number; reducedMotion?: boolean } = {},
): Walker {
  const w: Walker = {
    id,
    kind,
    u: slot.u,
    v: slot.v,
    path: [],
    glide: null,
    target: slot,
    facing: slot.facing,
    moving: false,
    alpha: 1,
    leaving: false,
    gone: false,
    holdUntil: 0,
    pendingTarget: null,
    victoryUntil: 0,
    emote: null,
    phase: hashPhase(id),
  };
  if (options.enterAtDoor && !options.reducedMotion) {
    const door = doorSlot(layout);
    w.u = door.u;
    w.v = door.v;
    w.alpha = 0;
    w.facing = 'sw';
    routeTo(w, slot, layout);
  }
  return w;
}

function sameSpot(a: HallSlot, b: HallSlot): boolean {
  return Math.abs(a.u - b.u) < 1e-6 && Math.abs(a.v - b.v) < 1e-6 && a.pose === b.pose && a.facing === b.facing;
}

function routeTo(w: Walker, slot: HallSlot, layout: HallLayout): void {
  w.target = slot;
  const from = { gx: Math.floor(w.u), gy: Math.floor(w.v) };
  w.path = findPath(layout, from, slot.stand);
  w.glide = { u: slot.u, v: slot.v };
  w.moving = true;
}

/**
 * Sends a walker to a new slot. With reduced motion it teleports. While holding (victory pose) the
 * new slot waits in `pendingTarget`.
 */
export function retarget(w: Walker, slot: HallSlot, layout: HallLayout, now: number, reducedMotion = false): void {
  if (sameSpot(w.target, slot) && !w.leaving) {
    w.target = slot;
    return;
  }
  if (reducedMotion) {
    w.target = slot;
    w.u = slot.u;
    w.v = slot.v;
    w.path = [];
    w.glide = null;
    w.moving = false;
    w.facing = slot.facing;
    w.pendingTarget = null;
    return;
  }
  if (now < w.holdUntil) {
    w.pendingTarget = slot;
    return;
  }
  routeTo(w, slot, layout);
}

/** Walks out through the door; `gone` turns true once it has faded at the door. */
export function sendToDoor(w: Walker, layout: HallLayout, now: number, reducedMotion = false): void {
  w.leaving = true;
  if (reducedMotion) {
    w.gone = true;
    return;
  }
  w.holdUntil = 0;
  w.pendingTarget = null;
  routeTo(w, doorSlot(layout), layout);
}

export function celebrate(w: Walker, now: number, reducedMotion = false): void {
  w.emote = { kind: 'check', until: now + EMOTE_MS };
  if (!reducedMotion) {
    w.victoryUntil = now + VICTORY_MS;
    w.holdUntil = now + VICTORY_MS;
  }
}

export function alert(w: Walker, now: number, kind: EmoteKind = 'alert'): void {
  w.emote = { kind, until: now + EMOTE_MS };
}

/** Advances one walker by `dtMs`. Returns true when it moved or changed (needs a redraw). */
export function stepWalker(w: Walker, dtMs: number, now: number, layout: HallLayout): boolean {
  let changed = false;
  if (w.emote && now >= w.emote.until) {
    w.emote = null;
    changed = true;
  }
  if (w.pendingTarget && now >= w.holdUntil) {
    const next = w.pendingTarget;
    w.pendingTarget = null;
    routeTo(w, next, layout);
    changed = true;
  }
  const fadeStep = dtMs / FADE_MS;
  if (!w.leaving && w.alpha < 1) {
    w.alpha = Math.min(1, w.alpha + fadeStep);
    changed = true;
  }
  if (!w.moving) {
    if (w.leaving) {
      w.alpha = Math.max(0, w.alpha - fadeStep);
      if (w.alpha === 0) w.gone = true;
      changed = true;
    }
    return changed;
  }
  let budget = (WALK_SPEED * dtMs) / 1000;
  while (budget > 0 && w.moving) {
    const next = w.path[0];
    const goal = next ? { u: next.gx + 0.5, v: next.gy + 0.5 } : w.glide;
    if (!goal) {
      w.moving = false;
      break;
    }
    const du = goal.u - w.u;
    const dv = goal.v - w.v;
    const dist = Math.hypot(du, dv);
    if (dist > 1e-4) w.facing = isoFacingForStep(du, dv);
    if (dist <= budget) {
      w.u = goal.u;
      w.v = goal.v;
      budget -= dist;
      if (next) w.path.shift();
      else {
        w.glide = null;
        w.moving = false;
      }
    } else {
      w.u += (du / dist) * budget;
      w.v += (dv / dist) * budget;
      budget = 0;
    }
    changed = true;
  }
  if (!w.moving && !w.leaving) w.facing = w.target.facing;
  return changed;
}

export interface WalkerPose {
  pose: IsoSlotPose | 'walk' | 'victory';
  facing: IsoFacing;
  lying: boolean;
  seated: boolean;
  /** Sort key while at rest on a seat or bed, else null (u + v). */
  slotZ: number | null;
}

/** What to draw for a walker now. */
export function walkerPose(w: Walker, now: number): WalkerPose {
  if (w.moving) return { pose: 'walk', facing: w.facing, lying: false, seated: false, slotZ: null };
  if (now < w.victoryUntil) return { pose: 'victory', facing: 'se', lying: false, seated: false, slotZ: null };
  const t = w.target;
  const atSlot = Math.abs(w.u - t.u) < 1e-3 && Math.abs(w.v - t.v) < 1e-3;
  if (!atSlot) return { pose: 'idle', facing: w.facing, lying: false, seated: false, slotZ: null };
  const onFurniture = t.z !== t.u + t.v;
  return {
    pose: t.pose,
    facing: t.facing,
    lying: Boolean(t.lying),
    seated: Boolean(t.seated),
    slotZ: onFurniture ? t.z : null,
  };
}
