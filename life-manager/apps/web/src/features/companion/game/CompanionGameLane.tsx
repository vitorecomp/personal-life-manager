/**
 * The top-bar idle game: an 80 px side-view lane above the header's 3px orange shelf (147 px when
 * expanded with the lane's toggle; the choice is kept in localStorage).
 *
 * - BATTLE while today's wave has monsters (one per open task due/scheduled today or overdue):
 *   the party stands at the left, monsters queue from the right, the running timer's task is the
 *   target (a bolt every ~3 s); completing a task kills its monster.
 * - TOWN otherwise: a street built from the town atlas (buildings unlock with the derived level)
 *   where Frieren wanders and hops onto perches (fences, the well rim and benches; rooftops too
 *   when the lane is expanded); the camera pans up when she climbs.
 *
 * Rendering is DOM + PixelSprite. Discrete state (poses, monsters, effects) is React state; the
 * continuous motion (walking, hops, camera) runs in a requestAnimationFrame loop that writes
 * `transform` straight to a few elements. The pure rules live in `./model`.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FUI_TOKENS, PixelSprite, usePrefersReducedMotion, usePrivacyMask } from '@hermes/ui';
import { startTimer } from '../../todos';
import { useAppStore } from '../../../shared/store/appStore';
import { useCompanionNudges } from '../useCompanionNudges';
import { gameAssetErrorMessage } from './api';
import { useDocumentVisible, useElementWidth, useStoredFlag } from './hooks';
import {
  MONSTER_CARD_WIDTH,
  MONSTER_TOOLTIP_WIDTH,
  MonsterCard,
  MonsterTooltip,
} from './MonsterCard';
import { DyingMonster, monsterEnterMs, MonsterUnit } from './MonsterUnit';
import {
  chooseMonster,
  hopHeight,
  isOpenTask,
  lanePerchProps,
  layoutTown,
  mulberry32,
  planWander,
  timeLeftLabel,
  WAVE_MAX_VISIBLE,
  type MonsterSpriteChoice,
  type TownLayout,
  type WanderOptions,
  type WanderStep,
  type WaveMonster,
  type WaveTask,
} from './model';
import { FRIEREN_CHIBI_FALLBACK, PARTY } from './party';
import { TownScene } from './TownScene';
import { useGameData } from './useGameData';

// ---------------------------------------------------------------------------
// Geometry & timing
// ---------------------------------------------------------------------------

export const GAME_SCALE = 2;
const FRAME_PX = 32 * GAME_SCALE;
/** Scene height above the shelf: a 64 px character on a 10 px street, 6 px of sky. */
export const SCENE_PX = 80;
/** Expanded scene height (a 150 px lane with the shelf): sky enough for the rooftops. */
export const SCENE_EXPANDED_PX = 147;
export const GROUND_PX = 10;
/** localStorage key of the expand / collapse choice (`'true'` = expanded). */
export const LANE_EXPANDED_STORAGE_KEY = 'hermes-game-lane-expanded';
/**
 * How far the camera may pan up to keep a perched character in frame. Together with the scene
 * height it caps perch heights: the prop she stands on must stay mostly visible, so in the 80 px
 * lane she reaches fence tops, the well rim and benches, not rooftops (those need the expanded
 * lane).
 */
const CAMERA_PAN_ALLOWANCE_PX = 12;
export function maxPerchElevation(scenePx: number): number {
  return Math.floor((scenePx - GROUND_PX - 32 * 2 + CAMERA_PAN_ALLOWANCE_PX) / 2);
}
export const MAX_PERCH_ELEVATION = maxPerchElevation(SCENE_PX);
export const SHELF_PX = 3;

/** Which perches Frieren may hop onto: low ones collapsed, rooftops as well when expanded. */
export function laneWanderOptions(expanded: boolean): WanderOptions {
  return {
    maxElevation: maxPerchElevation(expanded ? SCENE_EXPANDED_PX : SCENE_PX),
    perchProps: lanePerchProps(expanded),
  };
}
/** Left strip kept for the level chip (the town starts after it). */
const HUD_RESERVE_PX = 60;
const HUD_RESERVE_NATIVE = HUD_RESERVE_PX / GAME_SCALE;
const SLOT_SPACING_PX = 72;
const FIRST_SLOT_GAP_PX = 84;
const QUEUE_MARKER_PX = 44;
const FORMATION_GAP_NATIVE = 20;
/** Walking speed, native px per second. */
const WALK_SPEED = 24;
const HOP_MS = 520;
/** Native px a hop rises above the higher of its two surfaces. */
const HOP_LIFT = 3;
const PAN_MS = 1500;
const CAST_MS = 600;
const BOLT_RELEASE_MS = 240;
export const BOLT_MS = 360;
const HURT_MS = 300;
export const DEATH_MS = 900;
export const VICTORY_MS = 1100;
const FLOAT_MS = 1100;
/** Floating numbers start mid-body and rise 22 px, staying inside the scene. */
const FLOAT_BOTTOM_PX = GROUND_PX + 30;
const STREAM_CAST_MS = 700;
const LEVEL_UP_MS = 1600;

export const MASKED_TASK_TITLE = 'TASK ••••';

export interface LaneGeometry {
  width: number;
  widthNative: number;
  /** Leader's centre in battle, CSS px. */
  partyX: number;
  /** First monster slot's centre, CSS px. */
  firstSlotX: number;
  maxVisible: number;
  /** Where monsters walk in from, CSS px. */
  offscreenX: number;
}

const even = (n: number) => Math.round(n / 2) * 2;

export function laneGeometry(width: number): LaneGeometry {
  const w = Math.max(240, Math.floor(width));
  const partyX = even(Math.max(w * 0.12, HUD_RESERVE_PX + 76));
  const firstSlotX = partyX + FIRST_SLOT_GAP_PX;
  const room = w - QUEUE_MARKER_PX - (firstSlotX - FRAME_PX / 2);
  const maxVisible = Math.max(1, Math.min(WAVE_MAX_VISIBLE, Math.floor(room / SLOT_SPACING_PX)));
  return {
    width: w,
    widthNative: Math.floor(w / GAME_SCALE),
    partyX,
    firstSlotX,
    maxVisible,
    offscreenX: w + FRAME_PX,
  };
}

const slotX = (geo: LaneGeometry, index: number) => geo.firstSlotX + index * SLOT_SPACING_PX;
const memberScreenX = (geo: LaneGeometry, index: number) =>
  geo.partyX - PARTY[index]!.formationOffset * GAME_SCALE;

/** Where member `index` rests in town: by the campfire, else near the street start. */
function townSpot(town: TownLayout, index: number): number {
  const fire = town.props.find((p) => p.key === 'campfire');
  const base = fire ? fire.x + fire.w + 14 : town.walkMinX + 24;
  return Math.min(town.walkMaxX, Math.max(town.walkMinX, base + index * FORMATION_GAP_NATIVE));
}

// ---------------------------------------------------------------------------
// Motion simulation (mutable, driven by the rAF loop)
// ---------------------------------------------------------------------------

type Phase = 'town' | 'to-battle' | 'battle' | 'to-town';
type MovePose = 'idle' | 'walk' | 'hop' | 'sit';

interface MemberSim {
  x: number;
  elev: number;
  facing: 1 | -1;
  queue: WanderStep[];
  step: WanderStep | null;
  stepT: number;
  fromX: number;
  fromElev: number;
  pose: MovePose;
  rng: () => number;
}

interface Pan {
  fromCam: number;
  toCam: number;
  t: number;
  members: Array<{ fromScreen: number; toScreen: number }>;
}

interface Sim {
  phase: Phase;
  settled: boolean;
  camX: number;
  camY: number;
  pan: Pan | null;
  members: MemberSim[];
  dropToStreet: boolean;
}

function createSim(): Sim {
  return {
    phase: 'town',
    settled: false,
    camX: 0,
    camY: 0,
    pan: null,
    dropToStreet: false,
    members: PARTY.map((_, i) => ({
      x: 0,
      elev: 0,
      facing: 1,
      queue: [],
      step: null,
      stepT: 0,
      fromX: 0,
      fromElev: 0,
      pose: 'idle',
      rng: mulberry32((Date.now() + i * 7919) >>> 0),
    })),
  };
}

const battleWorldX = (geo: LaneGeometry, index: number) =>
  (geo.width + memberScreenX(geo, index)) / GAME_SCALE;

function startStep(m: MemberSim, step: WanderStep) {
  m.step = step;
  m.stepT = 0;
  m.fromX = m.x;
  m.fromElev = m.elev;
}

const easeInOut = (k: number) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

// ---------------------------------------------------------------------------
// Lane
// ---------------------------------------------------------------------------

interface Bolt {
  id: number;
  left: number;
  bottom: number;
  dx: number;
  dy: number;
  color: string;
  trail: string;
}

interface Floater {
  id: number;
  x: number;
  bottom: number;
  text: string;
  kind: 'damage' | 'xp';
}

interface DyingEntry {
  key: string;
  taskId: string;
  choice: MonsterSpriteChoice;
  centerX: number;
}

interface VisibleSnapshot {
  choice: MonsterSpriteChoice;
  centerX: number;
  title: string;
}

export interface CompanionGameLaneProps {
  onNavigate: (to: string) => void;
}

export function CompanionGameLane({ onNavigate }: CompanionGameLaneProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const memberRefs = useRef<Array<HTMLDivElement | null>>([]);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const monsterButtons = useRef(new Map<string, HTMLButtonElement>());

  const width = useElementWidth(rootRef, 960);
  const geo = useMemo(() => laneGeometry(width), [width]);
  const [expanded, setExpanded] = useStoredFlag(LANE_EXPANDED_STORAGE_KEY, false);
  const scenePx = expanded ? SCENE_EXPANDED_PX : SCENE_PX;
  const reducedMotion = usePrefersReducedMotion();
  const docVisible = useDocumentVisible();
  const motion = !reducedMotion;
  const live = motion && docVisible;
  const paused = !docVisible;

  const { isMasked } = usePrivacyMask();
  const queryClient = useQueryClient();
  const companionOpen = useAppStore((s) => s.companionOpen);
  const setCompanionOpen = useAppStore((s) => s.setCompanionOpen);
  const isAssistantStreaming = useAppStore((s) => s.isAssistantStreaming);
  const requestTaskInspect = useAppStore((s) => s.requestTaskInspect);
  const setSelectedEntity = useAppStore((s) => s.setSelectedEntity);
  const nudges = useCompanionNudges();

  const { wave, progress, assets, tasks, timer, xpReady } = useGameData({
    maxVisible: geo.maxVisible,
    visible: docVisible,
  });

  const town = useMemo(
    () => layoutTown({ widthNative: geo.widthNative, level: progress.level, leftReserve: HUD_RESERVE_NATIVE }),
    [geo.widthNative, progress.level],
  );

  const choices = useMemo(() => {
    const map = new Map<string, MonsterSpriteChoice>();
    for (const m of wave.monsters) {
      map.set(m.task.id, chooseMonster({ taskId: m.task.id, energy: m.energy, tier: m.tier }, assets));
    }
    return map;
  }, [wave.monsters, assets]);

  const titleOf = useCallback(
    (t: Pick<WaveTask, 'title'>) => (isMasked ? MASKED_TASK_TITLE : t.title),
    [isMasked],
  );

  // -- timeouts owned by the lane (cleared on unmount) -----------------------
  const timeouts = useRef(new Set<number>());
  const later = useCallback((ms: number, fn: () => void) => {
    const id = window.setTimeout(() => {
      timeouts.current.delete(id);
      fn();
    }, ms);
    timeouts.current.add(id);
  }, []);
  useEffect(() => {
    const pending = timeouts.current;
    return () => {
      pending.forEach((id) => window.clearTimeout(id));
      pending.clear();
    };
  }, []);

  const seq = useRef(0);
  const nextId = () => {
    seq.current += 1;
    return seq.current;
  };

  // -- effects state ----------------------------------------------------------
  const [dying, setDying] = useState<DyingEntry[]>([]);
  const [victory, setVictory] = useState<{ nonce: number; active: boolean }>({ nonce: 0, active: false });
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const [bolts, setBolts] = useState<Bolt[]>([]);
  const [casting, setCasting] = useState<Record<string, number>>({});
  const [monsterFx, setMonsterFx] = useState<Record<string, { hits: number; hurt: boolean }>>({});
  const [announcement, setAnnouncement] = useState('');
  const [levelUp, setLevelUp] = useState(false);
  const [streamNonce, setStreamNonce] = useState(0);
  const [motionState, setMotionState] = useState<Record<string, { pose: MovePose; facing: 1 | -1 }>>({});
  const [atPost, setAtPost] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [cardId, setCardId] = useState<string | null>(null);
  const [engageError, setEngageError] = useState<string | null>(null);

  const addFloater = useCallback(
    (f: Omit<Floater, 'id'>) => {
      const id = nextId();
      setFloaters((list) => [...list, { ...f, id }]);
      later(FLOAT_MS, () => setFloaters((list) => list.filter((x) => x.id !== id)));
    },
    [later],
  );

  // -- kills: a visible monster whose task closed (done, canceled or deleted) -----------
  const prevVisible = useRef<Map<string, VisibleSnapshot> | null>(null);
  const victorySeq = useRef(0);
  useEffect(() => {
    if (!tasks) return;
    const prev = prevVisible.current;
    const next = new Map<string, VisibleSnapshot>();
    wave.visible.forEach((m, i) => {
      const choice = choices.get(m.task.id);
      if (choice) next.set(m.task.id, { choice, centerX: slotX(geo, i), title: titleOf(m.task) });
    });
    prevVisible.current = next;
    if (!prev) return;

    const inWave = new Set(wave.monsters.map((m) => m.task.id));
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const kills: Array<VisibleSnapshot & { taskId: string; completed: boolean }> = [];
    for (const [taskId, snap] of prev) {
      if (inWave.has(taskId)) continue;
      const task = byId.get(taskId);
      // Rescheduled, or the timer that pulled it in stopped: it just leaves.
      if (task && isOpenTask(task)) continue;
      kills.push({ ...snap, taskId, completed: task?.status === 'done' });
    }
    if (kills.length === 0) return;

    setAnnouncement(`Defeated: ${kills.map((k) => k.title).join(', ')}`);
    setCardId((id) => (id && kills.some((k) => k.taskId === id) ? null : id));
    if (!motion) return;

    const stamp = nextId();
    const entries = kills.map((k) => ({
      key: `${k.taskId}-${stamp}`,
      taskId: k.taskId,
      choice: k.choice,
      centerX: k.centerX,
    }));
    const keys = new Set(entries.map((e) => e.key));
    setDying((list) => [...list.filter((d) => !kills.some((k) => k.taskId === d.taskId)), ...entries]);
    later(DEATH_MS, () => setDying((list) => list.filter((d) => !keys.has(d.key))));
    for (const k of kills) {
      if (k.completed) addFloater({ x: k.centerX, bottom: FLOAT_BOTTOM_PX, text: '+25 XP', kind: 'xp' });
    }
    victorySeq.current += 1;
    const nonce = victorySeq.current;
    setVictory({ nonce, active: true });
    later(VICTORY_MS, () => setVictory((v) => (v.nonce === nonce ? { nonce, active: false } : v)));
  }, [tasks, wave, choices, geo, titleOf, motion, later, addFloater]);

  // -- level up flash (only between two ready readings) -----------------------
  const lastLevel = useRef<number | null>(null);
  useEffect(() => {
    if (!xpReady) return;
    const prev = lastLevel.current;
    lastLevel.current = progress.level;
    if (prev === null || progress.level <= prev) return;
    setAnnouncement(`Level up! LV ${progress.level}`);
    if (!motion) return;
    setLevelUp(true);
    later(LEVEL_UP_MS, () => setLevelUp(false));
  }, [xpReady, progress.level, motion, later]);

  // -- mode ---------------------------------------------------------------------
  const desiredMode: 'battle' | 'town' =
    wave.monsters.length > 0 || dying.length > 0 || victory.active ? 'battle' : 'town';

  // -- motion simulation ------------------------------------------------------
  const simRef = useRef<Sim | null>(null);
  if (simRef.current === null) simRef.current = createSim();
  const geoRef = useRef(geo);
  const townRef = useRef(town);
  const sceneRef = useRef(scenePx);
  sceneRef.current = scenePx;
  const wanderRef = useRef<WanderOptions>(laneWanderOptions(expanded));
  const frozenRef = useRef(false);
  frozenRef.current = isAssistantStreaming;
  const reported = useRef<{ poses: string; atPost: boolean }>({ poses: '', atPost: false });

  const writeDom = useCallback(() => {
    const S = simRef.current!;
    if (worldRef.current) {
      worldRef.current.style.transform = `translate3d(${Math.round(S.camX)}px, ${Math.round(S.camY)}px, 0)`;
    }
    S.members.forEach((m, i) => {
      const el = memberRefs.current[i];
      if (!el) return;
      const x = Math.round(m.x) * GAME_SCALE - FRAME_PX / 2;
      const y = -Math.round(m.elev) * GAME_SCALE;
      el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    });
  }, []);

  const report = useCallback(() => {
    const S = simRef.current!;
    const g = geoRef.current;
    const poses = S.members.map((m) => `${m.pose}:${m.facing}`).join('|');
    const post =
      S.phase === 'battle' &&
      !S.pan &&
      S.members.every((m, i) => Math.abs(m.x - battleWorldX(g, i)) < 0.6 && m.elev === 0);
    if (poses !== reported.current.poses) {
      reported.current.poses = poses;
      const nextState: Record<string, { pose: MovePose; facing: 1 | -1 }> = {};
      S.members.forEach((m, i) => {
        nextState[PARTY[i]!.id] = { pose: m.pose, facing: m.facing };
      });
      setMotionState(nextState);
    }
    if (post !== reported.current.atPost) {
      reported.current.atPost = post;
      setAtPost(post);
    }
  }, []);

  const snapTo = useCallback((mode: 'battle' | 'town', staticPoses: boolean) => {
    const S = simRef.current!;
    const g = geoRef.current;
    const t = townRef.current;
    S.phase = mode;
    S.pan = null;
    S.camX = mode === 'battle' ? -g.width : 0;
    S.camY = 0;
    S.members.forEach((m, i) => {
      m.queue = [];
      m.step = null;
      m.elev = 0;
      m.facing = 1;
      m.x = mode === 'battle' ? battleWorldX(g, i) : townSpot(t, i);
      m.pose = staticPoses ? (mode === 'battle' ? 'idle' : 'sit') : 'idle';
    });
  }, []);

  // Geometry, town and mode changes (layout effect: positions are right before paint).
  useLayoutEffect(() => {
    const S = simRef.current!;
    const geoChanged = geoRef.current !== geo;
    const townChanged = townRef.current !== town;
    geoRef.current = geo;
    townRef.current = town;

    if (!motion || !S.settled) {
      snapTo(desiredMode, !motion);
      if (tasks !== undefined) S.settled = true;
    } else {
      if (townChanged && S.phase === 'town') S.dropToStreet = true;
      if (geoChanged && !S.pan) {
        if (S.phase === 'battle') S.camX = -geo.width;
        if (S.phase === 'town') {
          S.members.forEach((m) => {
            m.x = Math.min(town.walkMaxX, Math.max(town.walkMinX, m.x));
          });
        }
      }
      const heading = S.phase === 'battle' || S.phase === 'to-battle' ? 'battle' : 'town';
      if (heading !== desiredMode) {
        S.phase = desiredMode === 'battle' ? 'to-battle' : 'to-town';
        S.pan = null;
      }
    }
    writeDom();
    report();
  }, [geo, town, desiredMode, motion, tasks, snapTo, writeDom, report]);

  // Expand / collapse: new wander plans use the new perch set; collapsing climbs off the roofs.
  const lastExpanded = useRef(expanded);
  useLayoutEffect(() => {
    wanderRef.current = laneWanderOptions(expanded);
    if (lastExpanded.current === expanded) return;
    lastExpanded.current = expanded;
    const S = simRef.current!;
    S.members.forEach((m) => {
      m.queue = [];
    });
    if (!expanded && S.phase === 'town') S.dropToStreet = true;
  }, [expanded]);

  // The loop.
  useEffect(() => {
    if (!live) return undefined;
    const raf: (cb: FrameRequestCallback) => number =
      typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame.bind(window)
        : (cb) => window.setTimeout(() => cb(performance.now()), 16);
    const caf: (id: number) => void =
      typeof window.cancelAnimationFrame === 'function'
        ? window.cancelAnimationFrame.bind(window)
        : (id) => window.clearTimeout(id);

    let handle = 0;
    let last = performance.now();

    const advanceStep = (m: MemberSim, dt: number) => {
      const step = m.step;
      if (!step) return;
      m.stepT += dt;
      if (step.kind === 'walk') {
        const dir = step.toX >= m.x ? 1 : -1;
        m.facing = dir;
        m.pose = 'walk';
        const nextX = m.x + dir * WALK_SPEED * (dt / 1000);
        if ((dir > 0 && nextX >= step.toX) || (dir < 0 && nextX <= step.toX)) {
          m.x = step.toX;
          m.step = null;
        } else {
          m.x = nextX;
        }
      } else if (step.kind === 'hop') {
        const k = Math.min(1, m.stepT / HOP_MS);
        if (step.toX !== m.fromX) m.facing = step.toX > m.fromX ? 1 : -1;
        m.pose = 'hop';
        m.x = m.fromX + (step.toX - m.fromX) * k;
        m.elev = hopHeight(k, m.fromElev, step.toElevation, HOP_LIFT);
        if (k >= 1) {
          m.x = step.toX;
          m.elev = step.toElevation;
          m.step = null;
        }
      } else {
        m.pose = step.pose;
        if (m.stepT >= step.ms) m.step = null;
      }
    };

    const tick = (dt: number) => {
      const S = simRef.current!;
      const g = geoRef.current;
      const t = townRef.current;

      if (S.phase === 'to-battle' || S.phase === 'to-town') {
        if (!S.pan) {
          const busy = S.members.some((m) => m.elev > 0 || m.step?.kind === 'hop');
          if (busy) {
            // Climb down before leaving town.
            S.members.forEach((m) => {
              m.queue = [];
              if (m.step?.kind !== 'hop' && m.elev > 0) startStep(m, { kind: 'hop', toX: Math.round(m.x), toElevation: 0 });
              if (m.step && m.step.kind !== 'hop') m.step = null;
              advanceStep(m, dt);
            });
          } else {
            const toBattle = S.phase === 'to-battle';
            S.pan = {
              fromCam: S.camX,
              toCam: toBattle ? -g.width : 0,
              t: 0,
              members: S.members.map((m, i) => ({
                fromScreen: m.x * GAME_SCALE + S.camX,
                toScreen: toBattle ? memberScreenX(g, i) : townSpot(t, i) * GAME_SCALE,
              })),
            };
            S.members.forEach((m) => {
              m.queue = [];
              m.step = null;
            });
          }
        }
        if (S.pan) {
          const pan = S.pan;
          pan.t += dt;
          const k = easeInOut(Math.min(1, pan.t / PAN_MS));
          S.camX = pan.fromCam + (pan.toCam - pan.fromCam) * k;
          S.members.forEach((m, i) => {
            const leg = pan.members[i]!;
            const screen = leg.fromScreen + (leg.toScreen - leg.fromScreen) * k;
            const nextX = (screen - S.camX) / GAME_SCALE;
            if (Math.abs(nextX - m.x) > 0.01) m.facing = nextX > m.x ? 1 : -1;
            m.x = nextX;
            m.pose = 'walk';
          });
          if (pan.t >= PAN_MS) {
            S.camX = pan.toCam;
            S.pan = null;
            S.phase = S.phase === 'to-battle' ? 'battle' : 'town';
            S.members.forEach((m) => {
              m.pose = 'idle';
              if (S.phase === 'battle') m.facing = 1;
            });
          }
        }
      } else if (S.phase === 'battle') {
        S.camX = -g.width;
        S.members.forEach((m, i) => {
          const post = battleWorldX(g, i);
          if (Math.abs(post - m.x) < 0.6) {
            m.x = post;
            m.facing = 1;
            m.pose = 'idle';
          } else {
            const dir = post > m.x ? 1 : -1;
            const nextX = m.x + dir * WALK_SPEED * (dt / 1000);
            m.x = dir > 0 ? Math.min(post, nextX) : Math.max(post, nextX);
            m.facing = dir;
            m.pose = 'walk';
          }
        });
      } else if (!frozenRef.current) {
        S.camX = 0;
        if (S.dropToStreet) {
          S.dropToStreet = false;
          S.members.forEach((m) => {
            m.queue = [];
            if (m.elev > 0 && m.step?.kind !== 'hop') {
              startStep(m, { kind: 'hop', toX: Math.round(m.x), toElevation: 0 });
            } else if (m.step?.kind === 'walk') {
              m.step = null;
            }
          });
        }
        S.members.forEach((m) => {
          if (!m.step) {
            if (m.queue.length === 0) {
              m.queue = planWander({ x: m.x, elevation: m.elev }, t, m.rng, wanderRef.current);
            }
            const next = m.queue.shift();
            if (next) startStep(m, next);
          }
          advanceStep(m, dt);
        });
      }

      // The camera climbs with the leader (aiming at where a hop lands, not at its arc).
      const leader = S.members[0];
      if (leader) {
        const targetElev = leader.step?.kind === 'hop' ? leader.step.toElevation : leader.elev;
        const target = Math.max(0, GROUND_PX + targetElev * GAME_SCALE + FRAME_PX - sceneRef.current);
        const diff = target - S.camY;
        S.camY = Math.abs(diff) < 0.5 ? target : S.camY + diff * Math.min(1, dt / 160);
      }
    };

    const frame = (time: number) => {
      const dt = Math.min(100, Math.max(0, time - last));
      last = time;
      tick(dt);
      writeDom();
      report();
      handle = raf(frame);
    };
    handle = raf(frame);
    return () => caf(handle);
  }, [live, writeDom, report]);

  // While Hermes streams, Frieren keeps casting (replay the one-shot).
  useEffect(() => {
    if (!isAssistantStreaming || !live) return undefined;
    const id = window.setInterval(() => setStreamNonce((n) => n + 1), STREAM_CAST_MS);
    return () => window.clearInterval(id);
  }, [isAssistantStreaming, live]);

  // -- attacks ------------------------------------------------------------------
  const target = wave.visible.find((m) => m.isTarget) ?? null;
  const targetId = target?.task.id ?? null;
  const latest = useRef({ wave, geo });
  latest.current = { wave, geo };
  const lastDamage = useRef(new Map<string, number>());

  useEffect(() => {
    if (!targetId) return;
    const m = latest.current.wave.monsters.find((x) => x.task.id === targetId);
    if (m) lastDamage.current.set(targetId, m.damage);
  }, [targetId]);

  // When each visible monster reaches its slot (it walks in when it first shows up).
  const arrivals = useRef(new Map<string, number>());
  const visibleIdsKey = wave.visible.map((m) => m.task.id).join('|');
  useLayoutEffect(() => {
    const ids = new Set(visibleIdsKey ? visibleIdsKey.split('|') : []);
    for (const id of [...arrivals.current.keys()]) if (!ids.has(id)) arrivals.current.delete(id);
    const walk = motion ? monsterEnterMs(geo.offscreenX - geo.firstSlotX) : 0;
    for (const id of ids) if (!arrivals.current.has(id)) arrivals.current.set(id, Date.now() + walk);
  }, [visibleIdsKey, motion, geo]);

  useEffect(() => {
    if (!live || !atPost || !targetId) return undefined;
    let cancelled = false;
    const handles = new Set<number>();
    const schedule = (ms: number, fn: () => void) => {
      const h = window.setTimeout(() => {
        handles.delete(h);
        if (!cancelled) fn();
      }, ms);
      handles.add(h);
    };

    PARTY.forEach((member, i) => {
      const fire = () => {
        const { wave: w, geo: g } = latest.current;
        const index = w.visible.findIndex((x) => x.task.id === targetId);
        if (index < 0) return;
        const castId = nextId();
        setCasting((c) => ({ ...c, [member.id]: castId }));
        later(CAST_MS, () =>
          setCasting((c) => {
            if (c[member.id] !== castId) return c;
            const nextCasting = { ...c };
            delete nextCasting[member.id];
            return nextCasting;
          }),
        );
        later(BOLT_RELEASE_MS, () => {
          if (cancelled) return;
          const fromX = memberScreenX(g, i) + member.attack.originX * GAME_SCALE;
          const fromBottom = GROUND_PX + member.attack.originY * GAME_SCALE;
          const toX = slotX(g, index) - 14;
          const toBottom = GROUND_PX + 26;
          const boltId = nextId();
          setBolts((list) => [
            ...list,
            {
              id: boltId,
              left: fromX,
              bottom: fromBottom,
              dx: toX - fromX,
              dy: fromBottom - toBottom,
              color: member.attack.color,
              trail: member.attack.trail,
            },
          ]);
          later(BOLT_MS, () => {
            setBolts((list) => list.filter((b) => b.id !== boltId));
            const now = latest.current.wave.monsters.find((x) => x.task.id === targetId);
            if (!now) return;
            const before = lastDamage.current.get(targetId) ?? now.damage;
            const dealt = Math.max(0, now.damage - before);
            lastDamage.current.set(targetId, now.damage);
            setMonsterFx((fx) => ({
              ...fx,
              [targetId]: { hits: (fx[targetId]?.hits ?? 0) + 1, hurt: true },
            }));
            later(HURT_MS, () =>
              setMonsterFx((fx) =>
                fx[targetId] ? { ...fx, [targetId]: { ...fx[targetId]!, hurt: false } } : fx,
              ),
            );
            if (dealt > 0) {
              const idx = latest.current.wave.visible.findIndex((x) => x.task.id === targetId);
              addFloater({
                x: slotX(latest.current.geo, Math.max(0, idx)),
                bottom: FLOAT_BOTTOM_PX,
                text: `-${dealt}s`,
                kind: 'damage',
              });
            }
          });
        });
      };
      const loop = () => {
        // Hold fire until the target has walked into its slot.
        const wait = (arrivals.current.get(targetId) ?? 0) - Date.now();
        if (wait > 0) {
          schedule(wait + 250, loop);
          return;
        }
        fire();
        schedule(member.attack.intervalMs, loop);
      };
      schedule(member.attack.firstDelayMs + i * 450, loop);
    });

    return () => {
      cancelled = true;
      handles.forEach((h) => window.clearTimeout(h));
    };
  }, [live, atPost, targetId, later, addFloater]);

  // -- card / tooltip -----------------------------------------------------------
  const cardMonster = cardId ? (wave.visible.find((m) => m.task.id === cardId) ?? null) : null;
  useEffect(() => {
    if (cardId && !wave.visible.some((m) => m.task.id === cardId)) setCardId(null);
  }, [cardId, wave.visible]);

  useEffect(() => {
    if (!cardId) return undefined;
    const onDown = (e: MouseEvent) => {
      const node = e.target as Node | null;
      if (!node) return;
      if (cardRef.current?.contains(node)) return;
      if (monsterButtons.current.get(cardId)?.contains(node)) return;
      setCardId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const button = monsterButtons.current.get(cardId);
      setCardId(null);
      button?.focus();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [cardId]);

  const engageMutation = useMutation({
    // The backend's start_timer stops (and credits) any running timer in the same transaction,
    // so switching targets is one call.
    mutationFn: (task: WaveTask) =>
      startTimer({
        task_id: task.id,
        category: task.energy_level === 'deep' ? 'deep_work' : 'admin',
        timer_mode: 'pomodoro_25_5',
        work_minutes: 25,
        break_minutes: 5,
      }),
    onSuccess: () => {
      setEngageError(null);
      for (const key of ['active-timer', 'time-stats', 'tasks', 'tasks-capacity', 'tasks-flow', 'time-sessions']) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (err: unknown) => setEngageError(gameAssetErrorMessage(err)),
  });

  const activateMonster = useCallback((taskId: string) => {
    setEngageError(null);
    setCardId((id) => (id === taskId ? null : taskId));
  }, []);

  const openTask = (task: WaveTask) => {
    setCardId(null);
    setSelectedEntity(task.id, task.title);
    requestTaskInspect(task.id);
    onNavigate('/todos');
  };

  const overlayLeft = (centerX: number, w: number) =>
    Math.round(Math.min(Math.max(4, centerX - w / 2), geo.width - w - 4));
  const overlayTop = scenePx + SHELF_PX + 4;

  // -- render helpers -------------------------------------------------------------
  const monsterLabel = (m: WaveMonster) => {
    const bits = [`Monster: ${titleOf(m.task)}`, timeLeftLabel(m)];
    if (m.overdue) bits.push('overdue');
    if (m.tier !== 'normal') bits.push(m.tier);
    if (m.isTarget) bits.push('engaged');
    return bits.join(', ');
  };

  const hovered = hoverId && !cardId ? wave.visible.find((m) => m.task.id === hoverId) : undefined;
  const hoveredIndex = hovered ? wave.visible.indexOf(hovered) : -1;
  const cardIndex = cardMonster ? wave.visible.indexOf(cardMonster) : -1;

  const levelTitle =
    progress.nextLevelXp === null
      ? `LV ${progress.level} · ${progress.xp} XP (max level)`
      : `LV ${progress.level} · ${progress.xp} / ${progress.nextLevelXp} XP`;

  return (
    <div
      ref={rootRef}
      data-testid="companion-stage-ledge"
      data-fui="companion-stage"
      data-mode="ledge"
      data-game-mode={desiredMode}
      data-game-level={progress.level}
      data-lane-expanded={expanded ? 'true' : 'false'}
      role="group"
      aria-label="Frieren's quest lane"
      style={{
        position: 'relative',
        width: '100%',
        height: `${scenePx + SHELF_PX}px`,
        borderRadius: '0px',
      }}
    >
      <div
        id="companion-game-scene"
        data-testid="companion-game-scene"
        style={{
          position: 'relative',
          width: '100%',
          height: `${scenePx}px`,
          overflow: 'hidden',
          borderRadius: '0px',
        }}
      >
        {/* World strip: town (left half) + field (right half); the camera moves it. */}
        <div
          ref={worldRef}
          data-testid="companion-game-world"
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            width: `${geo.width * 2}px`,
            height: `${scenePx}px`,
            willChange: 'transform',
            zIndex: 1,
            borderRadius: '0px',
          }}
        >
          <TownScene
            layout={town}
            worldWidthPx={geo.width * 2}
            scale={GAME_SCALE}
            groundPx={GROUND_PX}
            animate={live}
          />
          {PARTY.map((member, i) => {
            const mv = motionState[member.id];
            let pose: string = mv?.pose ?? (desiredMode === 'battle' || motion ? 'idle' : 'sit');
            let spriteKey = 'base';
            if (victory.active) {
              pose = 'victory';
              spriteKey = `victory-${victory.nonce}`;
            } else if (casting[member.id]) {
              pose = 'cast';
            } else if (isAssistantStreaming) {
              pose = 'cast';
              spriteKey = `stream-${streamNonce}`;
            }
            const isLeader = i === 0;
            return (
              <div
                key={member.id}
                ref={(el) => {
                  memberRefs.current[i] = el;
                }}
                data-party-member={member.id}
                data-pose={pose}
                style={{
                  position: 'absolute',
                  left: 0,
                  bottom: `${GROUND_PX}px`,
                  width: `${FRAME_PX}px`,
                  height: `${FRAME_PX}px`,
                  willChange: 'transform',
                  zIndex: 3,
                  borderRadius: '0px',
                }}
              >
                {isLeader && nudges.length > 0 && (
                  <button
                    type="button"
                    data-testid="companion-ledge-nudge-badge"
                    aria-label={`${nudges.length} proactive Frieren nudge${nudges.length === 1 ? '' : 's'}`}
                    onClick={() => setCompanionOpen(true)}
                    style={{
                      position: 'absolute',
                      right: `${FRAME_PX - 6}px`,
                      bottom: '30px',
                      padding: '1px 5px',
                      backgroundColor: FUI_TOKENS.accentOrange,
                      color: FUI_TOKENS.bgCarbon,
                      border: `1px solid ${FUI_TOKENS.bgCarbon}`,
                      fontFamily: FUI_TOKENS.fontMono,
                      fontSize: '12px',
                      fontWeight: 700,
                      lineHeight: '16px',
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                      zIndex: 4,
                      borderRadius: '0px',
                    }}
                  >
                    ! {nudges.length}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={isLeader ? 'Frieren: open the companion (Cmd+J)' : member.name}
                  aria-expanded={isLeader ? companionOpen : undefined}
                  onClick={() => setCompanionOpen(!companionOpen)}
                  style={{
                    display: 'block',
                    padding: 0,
                    margin: 0,
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    lineHeight: 0,
                    borderRadius: '0px',
                  }}
                >
                  <PixelSprite
                    key={spriteKey}
                    data-testid={isLeader ? 'companion-mini-sprite' : `companion-party-${member.id}`}
                    descriptor={member.descriptor}
                    sheetUrl={member.sheetUrl}
                    fallback={FRIEREN_CHIBI_FALLBACK}
                    animation={pose}
                    scale={GAME_SCALE}
                    paused={paused}
                    flipX={(mv?.facing ?? 1) < 0}
                    alt={`${member.name} sprite`}
                  />
                </button>
              </div>
            );
          })}
        </div>

        {/* Field: monsters (screen coordinates) and combat effects. */}
        <div
          data-testid="companion-game-field"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 2,
            borderRadius: '0px',
          }}
        >
          {wave.visible.map((m, i) => {
            const choice = choices.get(m.task.id);
            if (!choice) return null;
            const fx = monsterFx[m.task.id];
            const centerX = slotX(geo, i);
            return (
              <span key={m.task.id} style={{ pointerEvents: 'auto' }}>
                <MonsterUnit
                  monster={m}
                  choice={choice}
                  centerX={centerX}
                  bottomPx={GROUND_PX}
                  scale={GAME_SCALE}
                  enterFromPx={geo.offscreenX - geo.firstSlotX}
                  animation={fx?.hurt && motion ? 'hurt' : 'idle'}
                  hitNonce={fx?.hits ?? 0}
                  hurt={Boolean(fx?.hurt)}
                  paused={paused}
                  motion={motion}
                  ariaLabel={monsterLabel(m)}
                  tooltipId={hovered?.task.id === m.task.id ? `companion-monster-tip-${m.task.id}` : undefined}
                  selected={cardId === m.task.id}
                  onHover={setHoverId}
                  onActivate={activateMonster}
                  buttonRef={(el) => {
                    if (el) monsterButtons.current.set(m.task.id, el);
                    else monsterButtons.current.delete(m.task.id);
                  }}
                />
              </span>
            );
          })}
          {dying.map((d) => (
            <DyingMonster
              key={d.key}
              taskId={d.taskId}
              choice={d.choice}
              centerX={d.centerX}
              bottomPx={GROUND_PX}
              scale={GAME_SCALE}
              paused={paused}
            />
          ))}
          {motion &&
            bolts.map((b) => (
              <span
                key={b.id}
                aria-hidden="true"
                className="hermes-game-bolt"
                data-testid="companion-game-bolt"
                style={{
                  position: 'absolute',
                  left: `${b.left}px`,
                  bottom: `${b.bottom}px`,
                  width: '8px',
                  height: '4px',
                  backgroundColor: b.color,
                  boxShadow: `-4px 0 0 ${b.trail}, -8px 0 0 rgba(248, 124, 24, 0.45), 0 0 4px ${b.color}`,
                  ['--hermes-bolt-dx' as string]: `${Math.round(b.dx)}px`,
                  ['--hermes-bolt-dy' as string]: `${Math.round(b.dy)}px`,
                  ['--hermes-bolt-ms' as string]: `${BOLT_MS}ms`,
                  borderRadius: '0px',
                }}
              />
            ))}
          {motion &&
            floaters.map((f) => (
              <span
                key={f.id}
                aria-hidden="true"
                className="hermes-game-float"
                data-testid={f.kind === 'xp' ? 'companion-game-xp-popup' : 'companion-game-damage'}
                style={{
                  position: 'absolute',
                  left: `${f.x}px`,
                  bottom: `${f.bottom}px`,
                  fontFamily: FUI_TOKENS.fontMono,
                  fontSize: '12px',
                  fontWeight: 700,
                  lineHeight: '12px',
                  whiteSpace: 'nowrap',
                  color: f.kind === 'xp' ? FUI_TOKENS.accentPhosphor : FUI_TOKENS.accentCream,
                  textShadow: `1px 1px 0 ${FUI_TOKENS.bgCarbon}, -1px -1px 0 ${FUI_TOKENS.bgCarbon}`,
                  borderRadius: '0px',
                }}
              >
                {f.text}
              </span>
            ))}
        </div>

        {/* HUD: level chip + XP bar (left), queued monsters (right). */}
        <div
          data-testid="companion-game-level"
          className={levelUp ? 'hermes-game-level-up' : undefined}
          title={levelTitle}
          style={{
            position: 'absolute',
            left: '4px',
            top: '4px',
            zIndex: 5,
            width: '50px',
            padding: '1px 0 0',
            backgroundColor: FUI_TOKENS.bgPanel,
            color: FUI_TOKENS.accentOrange,
            border: `1px solid ${FUI_TOKENS.accentOrange}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            fontWeight: 700,
            lineHeight: '14px',
            textAlign: 'center',
            boxSizing: 'border-box',
            borderRadius: '0px',
          }}
        >
          LV {progress.level}
          <div
            data-testid="companion-game-xp-bar"
            role="progressbar"
            aria-label={levelTitle}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress.progress * 100)}
            style={{
              marginTop: '1px',
              height: '3px',
              backgroundColor: FUI_TOKENS.borderHairline,
              borderRadius: '0px',
            }}
          >
            <div
              style={{
                width: `${Math.round(progress.progress * 100)}%`,
                height: '100%',
                backgroundColor: FUI_TOKENS.accentOrange,
                borderRadius: '0px',
              }}
            />
          </div>
        </div>
        {wave.queued > 0 && desiredMode === 'battle' && (
          <div
            data-testid="companion-game-queue"
            aria-label={`${wave.queued} more monster${wave.queued === 1 ? '' : 's'} queued`}
            style={{
              position: 'absolute',
              right: '6px',
              bottom: `${GROUND_PX + 22}px`,
              zIndex: 5,
              padding: '1px 4px',
              backgroundColor: FUI_TOKENS.bgCarbon,
              color: FUI_TOKENS.inkStark,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              lineHeight: '14px',
              borderRadius: '0px',
            }}
          >
            +{wave.queued}
          </div>
        )}
        {/* Expand / collapse (top right: clear of the +N marker and of Frieren's nudge badge). */}
        <button
          type="button"
          className="hermes-game-lane-toggle"
          data-testid="companion-game-expand-toggle"
          aria-label={expanded ? 'Collapse the quest lane' : 'Expand the quest lane'}
          aria-expanded={expanded}
          aria-controls="companion-game-scene"
          title={expanded ? 'Collapse the quest lane' : 'Expand the quest lane (rooftops unlock)'}
          onClick={() => setExpanded(!expanded)}
          style={{
            position: 'absolute',
            right: '4px',
            top: '4px',
            zIndex: 5,
            minWidth: '22px',
            height: '18px',
            padding: '0 4px',
            backgroundColor: FUI_TOKENS.bgPanel,
            color: FUI_TOKENS.accentOrange,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            fontWeight: 700,
            lineHeight: '16px',
            cursor: 'pointer',
            borderRadius: '0px',
          }}
        >
          {expanded ? '▲' : '▼'}
        </button>
      </div>

      {/* 3px #F87C18 shelf */}
      <div
        data-companion-ledge="true"
        style={{
          width: '100%',
          height: '3px',
          backgroundColor: FUI_TOKENS.accentOrange,
          borderRadius: '0px',
        }}
      />

      {hovered && (
        <MonsterTooltip
          id={`companion-monster-tip-${hovered.task.id}`}
          left={overlayLeft(slotX(geo, hoveredIndex), MONSTER_TOOLTIP_WIDTH)}
          top={overlayTop}
          title={titleOf(hovered.task)}
          timeLeft={timeLeftLabel(hovered)}
          overdue={hovered.overdue}
        />
      )}
      {cardMonster && (
        <div ref={cardRef}>
          <MonsterCard
            left={overlayLeft(slotX(geo, cardIndex), MONSTER_CARD_WIDTH)}
            top={overlayTop}
            title={titleOf(cardMonster.task)}
            timeLeft={timeLeftLabel(cardMonster)}
            overdue={cardMonster.overdue}
            engaged={timer.running && timer.taskId === cardMonster.task.id}
            engaging={engageMutation.isPending}
            error={engageError}
            onEngage={() => engageMutation.mutate(cardMonster.task)}
            onOpen={() => openTask(cardMonster.task)}
            onClose={() => {
              const button = monsterButtons.current.get(cardMonster.task.id);
              setCardId(null);
              button?.focus();
            }}
          />
        </div>
      )}

      <div
        aria-live="polite"
        data-testid="companion-game-announcer"
        style={{
          position: 'absolute',
          width: '1px',
          height: '1px',
          overflow: 'hidden',
          clip: 'rect(0 0 0 0)',
          whiteSpace: 'nowrap',
          borderRadius: '0px',
        }}
      >
        {announcement}
      </div>
    </div>
  );
}
